begin;

create table if not exists telegram_game_private.username_roll_items (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null references telegram_game_private.accounts(telegram_id) on delete cascade,
  wallet_scope text not null,
  name text not null,
  rarity text not null check (rarity in ('common','rare','epic','legendary','mythic','exclusive')),
  currency text not null check (currency in ('rubles','crystals')),
  price bigint not null check (price > 0),
  status text not null default 'rolled' check (status in ('rolled','saved','sold')),
  created_at timestamptz not null default now()
);

alter table telegram_game_private.username_roll_items enable row level security;
revoke all on telegram_game_private.username_roll_items from public,anon,authenticated;
create unique index if not exists username_roll_active_name
  on telegram_game_private.username_roll_items(name,currency) where status <> 'sold';
create unique index if not exists username_roll_pending
  on telegram_game_private.username_roll_items(telegram_id,wallet_scope) where status='rolled';
create index if not exists username_roll_inventory
  on telegram_game_private.username_roll_items(telegram_id,wallet_scope,created_at desc) where status='saved';

create or replace function public.telegram_game_username_roll(
  p_telegram_id bigint,p_action text,p_request_id uuid,p_args jsonb
)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  account telegram_game_private.accounts%rowtype;
  item telegram_game_private.username_roll_items%rowtype;
  receipt telegram_game_private.receipts%rowtype;
  cost constant bigint:=850000;
  rarities constant text[]:=array['common','rare','epic','legendary','mythic','exclusive'];
  rubles constant bigint[]:=array[250000,800000,2000000,6000000,22000000,90000000];
  crystals constant bigint[]:=array[60,200,500,1500,5500,22500];
  lengths constant int[]:=array[7,6,5,3,2,1];
  alphabet constant text:='abcdefghijklmnopqrstuvwxyz0123456789';
  dice int;
  tier int;
  curr text;
  candidate text;
  credited bigint:=0;
  details jsonb:='{}';
begin
  if p_action is null or p_action not in ('username-roll-state','username-roll','username-roll-save','username-roll-sell')
    or (p_action<>'username-roll-state' and p_request_id is null) then
    raise exception 'Неизвестное действие.' using errcode='22023';
  end if;
  select * into account from telegram_game_private.accounts where telegram_id=p_telegram_id for update;
  if not found or account.wallet_scope is distinct from coalesce(p_args->>'walletScope','preview') then
    raise exception 'Открой игру заново, чтобы обновить профиль.' using errcode='P0001';
  end if;
  if p_action<>'username-roll-state' then
    select * into receipt from telegram_game_private.receipts where telegram_id=p_telegram_id and request_id=p_request_id;
    if found then
      if receipt.action<>p_action or receipt.arguments<>p_args then
        raise exception 'Запрос уже обработан.' using errcode='P0001';
      end if;
      details:=receipt.response;
    else
      if p_action='username-roll' then
        if exists(select 1 from telegram_game_private.username_roll_items
          where telegram_id=p_telegram_id and wallet_scope=account.wallet_scope and status='rolled') then
          raise exception 'Сначала сохрани или продай выпавший юз.' using errcode='P0001';
        end if;
        if account.balance<cost then raise exception 'Недостаточно рублей.' using errcode='P0001'; end if;
        dice:=telegram_game_private.draw(10000);
        tier:=case when dice<6200 then 1 when dice<8800 then 2 when dice<9800 then 3
          when dice<9980 then 4 when dice<9998 then 5 else 6 end;
        curr:=case when telegram_game_private.draw(100)<5 then 'crystals' else 'rubles' end;
        -- Короткие имена ограничены. Если свободный экземпляр не найден,
        -- транзакция завершается без списания и без скрытой подмены редкости.
        for attempt in 1..160 loop
          select upper(string_agg(substr(alphabet,1+telegram_game_private.draw(36),1),'' order by ordinal))
            into candidate from generate_series(1,lengths[tier]) ordinal;
          if exists(select 1 from telegram_game_private.usernames u where lower(ltrim(u.name,'@'))=lower(candidate)) then
            continue;
          end if;
          insert into telegram_game_private.username_roll_items(telegram_id,wallet_scope,name,rarity,currency,price)
          values(p_telegram_id,account.wallet_scope,lower(candidate),rarities[tier],curr,
                 case when curr='crystals' then crystals[tier] else rubles[tier] end)
          on conflict do nothing returning * into item;
          if found then exit; end if;
        end loop;
        if item.id is null then raise exception 'Нет свободного юза этой редкости. Деньги не списаны.' using errcode='P0001'; end if;
        update telegram_game_private.accounts set balance=balance-cost where telegram_id=p_telegram_id;
      else
        if coalesce(p_args->>'usernameId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
          raise exception 'Выбери юз.' using errcode='22023';
        end if;
        select * into item from telegram_game_private.username_roll_items
          where id=(p_args->>'usernameId')::uuid and telegram_id=p_telegram_id
            and wallet_scope=account.wallet_scope and status<>'sold' for update;
        if not found then raise exception 'Юз уже продан или недоступен.' using errcode='P0001'; end if;
        if p_action='username-roll-save' then
          update telegram_game_private.username_roll_items set status='saved' where id=item.id;
        else
          credited:=item.price/2;
          if (case when item.currency='rubles' then account.balance else account.user_crystals end)>9007199254740991-credited then
            raise exception 'Сумма превышает лимит баланса.' using errcode='P0001';
          end if;
          update telegram_game_private.username_roll_items set status='sold' where id=item.id;
          update telegram_game_private.accounts
             set balance=balance+case when item.currency='rubles' then credited else 0 end,
                 user_crystals=user_crystals+case when item.currency='crystals' then credited else 0 end
           where telegram_id=p_telegram_id;
          details:=jsonb_build_object('usernameCredit',credited,'usernameCurrency',item.currency);
        end if;
      end if;
      insert into telegram_game_private.receipts(telegram_id,request_id,action,arguments,response)
        values(p_telegram_id,p_request_id,p_action,p_args,details);
    end if;
  end if;

  return telegram_game_private.snapshot(p_telegram_id)||details||jsonb_build_object(
    'usernameRoll', (select to_jsonb(i)-'telegram_id'-'wallet_scope'
      from telegram_game_private.username_roll_items i
      where i.telegram_id=p_telegram_id and i.wallet_scope=account.wallet_scope and i.status='rolled'),
    'usernameRollCollection', coalesce((select jsonb_agg(to_jsonb(i)-'telegram_id'-'wallet_scope' order by i.created_at desc,i.id)
       from telegram_game_private.username_roll_items i
       where i.telegram_id=p_telegram_id and i.wallet_scope=account.wallet_scope and i.status='saved'),'[]'::jsonb));
end;
$$;

revoke all on function public.telegram_game_username_roll(bigint,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.telegram_game_username_roll(bigint,text,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
