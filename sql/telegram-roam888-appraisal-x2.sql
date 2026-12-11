begin;

-- Serialize this change with other deployments and legacy appraisals.
select pg_advisory_xact_lock(hashtextextended('simcard:roam888-appraisal-x2',0));
set local lock_timeout='10s';
lock table telegram_game_private.accounts, telegram_game_private.numbers,
  telegram_game_private.market_lots, telegram_game_private.auctions,
  telegram_game_private.rentals in share row exclusive mode;

do $migration$
declare
  routine text:=pg_get_functiondef('telegram_game_private.roam888_quote(text)'::regprocedure);
  original constant text:='select coalesce(c.crystals, case';
  replacement constant text:='select 2 * coalesce(c.crystals, case';
begin
  if strpos(routine,replacement)>0 then return; end if;
  if strpos(routine,original)=0 then
    raise exception 'Не найдена формула кристальной оценки +888';
  end if;
  execute replace(routine,original,replacement);

  update telegram_game_private.numbers
    set price=price*2, original_data=original_data||jsonb_build_object(
      'crystal_value',(original_data->>'crystal_value')::bigint*2)
    where formatted like '+888 %' and original_data->>'crystal_value' ~ '^[1-9][0-9]{0,8}$';

  -- Reprice the stored asset in open offers. Existing bids and asking prices are contractual.
  update telegram_game_private.market_lots set asset_data=asset_data||jsonb_build_object(
    'crystal_value',(asset_data->>'crystal_value')::bigint*2,'price',(asset_data->>'price')::bigint*2)
    where status='active' and asset_kind='number' and asset_data->>'formatted' like '+888 %'
      and asset_data->>'crystal_value' ~ '^[1-9][0-9]{0,8}$' and asset_data->>'price' ~ '^[0-9]{1,14}$';
  update telegram_game_private.auctions set asset_data=asset_data||jsonb_build_object(
    'crystal_value',(asset_data->>'crystal_value')::bigint*2,'price',(asset_data->>'price')::bigint*2)
    where status='active' and asset_kind='number' and asset_data->>'formatted' like '+888 %'
      and asset_data->>'crystal_value' ~ '^[1-9][0-9]{0,8}$' and asset_data->>'price' ~ '^[0-9]{1,14}$';
  update telegram_game_private.rentals set asset_data=asset_data||jsonb_build_object(
    'crystal_value',(asset_data->>'crystal_value')::bigint*2,'price',(asset_data->>'price')::bigint*2)
    where status in ('open','rented') and asset_kind='number' and asset_data->>'formatted' like '+888 %'
      and asset_data->>'crystal_value' ~ '^[1-9][0-9]{0,8}$' and asset_data->>'price' ~ '^[0-9]{1,14}$';
end $migration$;

commit;
