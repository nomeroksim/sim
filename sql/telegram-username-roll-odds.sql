begin;

-- Цена крутки, оценка и валюта продажи сохраняются.
-- 100 000 исходов дают шаг вероятности 0,001 процентного пункта.
do $migration$
declare
  routine text:=pg_get_functiondef('public.telegram_game_username_roll(bigint,text,uuid,jsonb)'::regprocedure);
  previous_odds constant text:=$previous$        dice:=telegram_game_private.draw(10000);
        tier:=case when dice<6200 then 1 when dice<8800 then 2 when dice<9800 then 3
          when dice<9980 then 4 when dice<9998 then 5 else 6 end;$previous$;
  adjusted_odds constant text:=$adjusted$        dice:=telegram_game_private.draw(100000);
        tier:=case when dice<76000 then 1 when dice<95000 then 2 when dice<99500 then 3
          when dice<99970 then 4 when dice<99999 then 5 else 6 end;$adjusted$;
begin
  if strpos(routine,adjusted_odds)>0 then return; end if;
  if strpos(routine,previous_odds)=0 then
    raise exception 'Не найдены действующие пороги редкости юзов';
  end if;
  execute replace(routine,previous_odds,adjusted_odds);
end;
$migration$;

notify pgrst,'reload schema';
commit;
