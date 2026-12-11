begin;

create table if not exists telegram_game_private.account_level_config (
  singleton boolean primary key default true check(singleton),
  exp_per_roll integer not null check(exp_per_roll between 1 and 10000)
);
alter table telegram_game_private.account_level_config enable row level security;
revoke all on telegram_game_private.account_level_config from public,anon,authenticated;
insert into telegram_game_private.account_level_config(exp_per_roll) values(10)
  on conflict(singleton) do nothing;

create or replace function telegram_game_private.account_roll_exp(rolls integer)
returns integer language sql stable set search_path=pg_catalog as $$
  select exp_per_roll*rolls from telegram_game_private.account_level_config where singleton
$$;
revoke all on function telegram_game_private.account_roll_exp(integer) from public,anon,authenticated;

-- Level n is reached at 500 * (1 + ... + n) total EXP.
-- Keep the existing high-water mark so earned and spent points survive the change.
create or replace function telegram_game_private.skill_earned(experience bigint)
returns integer language sql immutable set search_path=pg_catalog as $$
  select floor((sqrt(1 + greatest(coalesce(experience,0),0)::numeric / 62.5) - 1) / 2)::integer
$$;
revoke all on function telegram_game_private.skill_earned(bigint) from public,anon,authenticated;

do $migration$
declare
  patch record;
  source text;
begin
  for patch in select * from (values
    ('public.telegram_game_action(text,text,text,uuid,jsonb)',
      'account telegram_game_private.accounts%rowtype;',
      E'account telegram_game_private.accounts%rowtype;\n  roll_exp integer;'),
    ('public.telegram_game_action(text,text,text,uuid,jsonb)',
      'xp=xp+case when rolls=5 then 20 else 3 end,last_roll_at=clock_timestamp() where telegram_id=pid;',
      'xp=xp+telegram_game_private.account_roll_exp(rolls),last_roll_at=clock_timestamp() where telegram_id=pid returning xp-account.xp into roll_exp;'),
    ('public.telegram_game_action(text,text,text,uuid,jsonb)',
      $old$result := jsonb_build_object('rolled',matches,'autoSoldCredit',auto_sale_credit);$old$,
      $new$result := jsonb_build_object('rolled',matches,'autoSoldCredit',auto_sale_credit,
      'rollExp',roll_exp);$new$),
    ('public.telegram_game_username_roll(bigint,text,uuid,jsonb)',
      'account telegram_game_private.accounts%rowtype;',
      E'account telegram_game_private.accounts%rowtype;\n  roll_exp integer;'),
    ('public.telegram_game_username_roll(bigint,text,uuid,jsonb)',
      $old$set balance=balance-cost*roll_count, rounds=rounds+roll_count
          where telegram_id=p_telegram_id;$old$,
      $new$set balance=balance-cost*roll_count, rounds=rounds+roll_count,
              xp=xp+telegram_game_private.account_roll_exp(roll_count)
          where telegram_id=p_telegram_id returning xp-account.xp into roll_exp;
        details:=details||jsonb_build_object('rollExp',roll_exp);$new$)
  ) as patches(signature,original,replacement)
  loop
    source:=pg_get_functiondef(patch.signature::regprocedure);
    if strpos(source,patch.replacement)>0 then continue; end if;
    if strpos(source,patch.original)=0 then
      raise exception 'Не найдена точка начисления EXP: %',patch.signature;
    end if;
    execute replace(source,patch.original,patch.replacement);
  end loop;
end $migration$;

insert into telegram_game_private.skill_progress as s(telegram_id,wallet_scope,earned)
select telegram_id,wallet_scope,telegram_game_private.skill_earned(xp)
from telegram_game_private.accounts where telegram_game_private.skill_earned(xp)>0
on conflict(telegram_id,wallet_scope) do update set earned=excluded.earned where s.earned<excluded.earned;

commit;
