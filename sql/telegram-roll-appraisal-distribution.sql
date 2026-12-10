begin;

-- Сохраняем диапазоны оценок и шансы редкостей. Внутри диапазона
-- основная часть обычных выпадений тарифа получает более низкую оценку.
do $migration$
declare
  rollout text:=pg_get_functiondef('public.telegram_game_action(text,text,text,uuid,jsonb)'::regprocedure);
  epic_old constant text:='price := 40000+telegram_game_private.draw(110001);';
  epic_new constant text:=$epic$price := case when telegram_game_private.draw(100)<92
          then 40000+telegram_game_private.draw(17000)
          else 57000+telegram_game_private.draw(93001)
        end;$epic$;
  legendary_old constant text:='price := 85000+telegram_game_private.draw(265001);';
  legendary_new constant text:=$legendary$price := case when telegram_game_private.draw(100)<95
          then 85000+telegram_game_private.draw(35000)
          else 120000+telegram_game_private.draw(230001)
        end;$legendary$;
begin
  if strpos(rollout,epic_new)>0 and strpos(rollout,legendary_new)>0 then return; end if;
  if strpos(rollout,epic_old)=0 or strpos(rollout,legendary_old)=0
      or strpos(rollout,$branch$if tariff.id='epic' and rarity_index=3 then$branch$)=0
      or strpos(rollout,$branch$elsif tariff.id='legendary' and rarity_index=3 then$branch$)=0 then
    raise exception 'Не найдены действующие формулы оценки эпических номеров по тарифам';
  end if;
  execute replace(replace(rollout,epic_old,epic_new),legendary_old,legendary_new);
end;
$migration$;

notify pgrst,'reload schema';
commit;
