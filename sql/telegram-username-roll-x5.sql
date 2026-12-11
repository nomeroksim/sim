begin;

-- Reuse the active roll routine so odds, skill discounts, and payouts stay in sync.
do $migration$
declare
  routine text:=pg_get_functiondef('public.telegram_game_username_roll(bigint,text,uuid,jsonb)'::regprocedure);
  patch record;
begin
  if strpos(routine,'roll_count integer;')>0 then return; end if;
  for patch in select * from (values
    ($old$  dice int;$old$, $new$  dice int;
  roll_count integer;
  batch jsonb:='[]';$new$),
    ($old$        if account.balance<cost then$old$, $new$        if p_args ? 'count' and (
          jsonb_typeof(p_args->'count') is distinct from 'number'
          or p_args->>'count' not in ('1','5')
        ) then
          raise exception 'Выбери 1 или 5 круток.' using errcode='22023';
        end if;
        roll_count:=coalesce((p_args->>'count')::integer,1);
        if account.balance<cost*roll_count then$new$),
    ($old$        dice:=telegram_game_private.draw($old$, $new$        for spin in 1..roll_count loop
        item:=null;
        dice:=telegram_game_private.draw($new$),
    ($old$        update telegram_game_private.accounts set balance=balance-cost where telegram_id=p_telegram_id;$old$, $new$          if roll_count=5 then
            update telegram_game_private.username_roll_items
              set status='saved' where id=item.id returning * into item;
            batch:=batch||jsonb_build_array(to_jsonb(item)-'telegram_id'-'wallet_scope');
          end if;
        end loop;
        if roll_count=5 then details:=jsonb_build_object('usernameRollBatch',batch); end if;
        update telegram_game_private.accounts
          set balance=balance-cost*roll_count, rounds=rounds+roll_count
          where telegram_id=p_telegram_id;$new$)
  ) as patches(original,replacement)
  loop
    if strpos(routine,patch.original)=0 or
       strpos(substr(routine,strpos(routine,patch.original)+length(patch.original)),patch.original)>0 then
      raise exception 'Не найдена однозначная точка обновления крутки юзов: %',patch.original;
    end if;
    routine:=replace(routine,patch.original,patch.replacement);
  end loop;
  execute routine;
  routine:=pg_get_functiondef('public.admin_telegram_stats(text)'::regprocedure);
  if strpos(routine,'from telegram_game_private.usernames u join inventory i using (telegram_id)')=0 then
    raise exception 'Не найден счётчик юзов в статистике';
  end if;
  execute replace(routine,
    $old$(select count(*) from telegram_game_private.usernames u join inventory i using (telegram_id))$old$,
    $new$((select count(*) from telegram_game_private.usernames u join inventory i using (telegram_id))
      +(select count(*) from telegram_game_private.username_roll_items r join inventory i using (telegram_id)
        where r.status='saved' and r.wallet_scope=i.wallet_scope))$new$);
end $migration$;

commit;
