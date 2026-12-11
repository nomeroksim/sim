begin;

-- This flag belongs to the preserved collection item, not to the nickname.
alter table telegram_game_private.usernames
  add column if not exists omit_from_rating_value boolean not null default false;

do $migration$
declare
  patch record;
  routine text;
  preserved integer;
begin
  update telegram_game_private.usernames u set omit_from_rating_value=true
    from telegram_game_private.accounts a
    where a.telegram_id=u.telegram_id and a.public_number=24 and lower(ltrim(u.name,'@'))='vip';
  get diagnostics preserved=row_count;
  if preserved<>1 then raise exception 'Не найдена единственная сохранённая запись @vip игрока №24'; end if;

  for patch in select * from (values
    ('public.telegram_game_rating(bigint,text,jsonb)',
      'not a.is_game_owner','not a.is_game_owner and a.public_number is distinct from 13'),
    ('public.telegram_game_rating(bigint,text,jsonb)',
      'select count(*) count,coalesce(sum(price),0) total,',
      'select count(*) count,coalesce(sum(price) filter(where not omit_from_rating_value),0) total,'),
    ('public.telegram_game_rating(bigint,text,jsonb)',
      '(wallet_scope=wallet or is_game_owner)','(wallet_scope=wallet or is_game_owner or public_number=13)'),
    ('public.telegram_game_rating(bigint,text,jsonb)',
      'where is_game_owner order by telegram_id limit 1',
      'where is_game_owner or public_number=13 order by (public_number=13) desc nulls last,telegram_id limit 1'),
    ('telegram_game_private.award_rating_season(text)',
      'not a.is_game_owner','not a.is_game_owner and a.public_number is distinct from 13'),
    ('telegram_game_private.award_rating_season(text)',
      'sum(u.price) from telegram_game_private.usernames u where u.telegram_id=a.telegram_id',
      'sum(u.price) filter(where not u.omit_from_rating_value) from telegram_game_private.usernames u where u.telegram_id=a.telegram_id'),
    ('public.admin_telegram_stats(text)',
      'not p.is_game_owner','not p.is_game_owner and p.public_number is distinct from 13')
  ) as patches(signature,original,replacement)
  loop
    routine:=pg_get_functiondef(patch.signature::regprocedure);
    if strpos(routine,patch.replacement)>0 then continue; end if;
    if strpos(routine,patch.original)=0 then
      raise exception 'Не найдена точка изменения рейтинга: %',patch.signature;
    end if;
    execute replace(routine,patch.original,patch.replacement);
  end loop;
end $migration$;

commit;
