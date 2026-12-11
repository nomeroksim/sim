import { createLaunchTicketCodec, createSessionCodec, verifyTelegramInitData } from "./security.mjs";
import { starsHandler } from "./stars.ts";

const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const projectUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = (() => {
  try {
    const key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}")?.default;
    if (typeof key === "string" && key.startsWith("sb_secret_")) return key;
  } catch {
    // Older runtimes can still supply the legacy service-role JWT.
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
})();
const databaseHeaders = {
  apikey: serviceKey,
  "Content-Type": "application/json",
  ...(!serviceKey.startsWith("sb_secret_") && serviceKey ? { Authorization: "Bearer " + serviceKey } : {}),
};
const configuredOrigin = Deno.env.get("TELEGRAM_GAME_ORIGIN") ?? "";
const allowedOrigin = (() => {
  try {
    const url = new URL(configuredOrigin);
    return url.protocol === "https:" ? url.origin : "";
  } catch {
    return "";
  }
})();
const sessions = botToken ? createSessionCodec(botToken) : null;
const adminSessions = botToken ? createSessionCodec(botToken, "admin") : null;
const launchTickets = botToken ? createLaunchTicketCodec(botToken) : null;
const stars = starsHandler(botToken, projectUrl, databaseHeaders);
const mutationActions = new Set(["skill-buy", "roll", "save", "sell", "sell-many", "buy-pack", "buy-card", "market-list", "market-list-username", "market-buy", "market-cancel", "auction-create", "auction-bid", "auction-buyout", "auction-cancel", "rent-create", "rent-start", "rent-cancel", "rent-terminate", "pass-queue", "pass-use", "pass-task", "pass-equip", "pass-levels", "upgrade-play"]);
const profileActions = new Set(["profile", "link-profile", "activate-original"]);
const storeActions = new Set(["store", "buy-pack", "buy-card"]);
const duelActions = new Set(["duel-lobby", "duel-create", "duel-join", "duel-cancel"]);
const marketActions = new Set(["market", "market-list", "market-list-username", "market-buy", "market-cancel"]);
const auctionActions = new Set(["auction", "auction-create", "auction-bid", "auction-buyout", "auction-cancel"]);
const rentalActions = new Set(["rentals", "rent-create", "rent-start", "rent-cancel", "rent-terminate"]);
const passActions = new Set(["pass", "pass-queue", "pass-use", "pass-task", "pass-equip", "pass-levels"]);
const requestPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
mutationActions.add("blackjack-move");
const blackjackActions = new Set(["blackjack-state", "blackjack-move"]);
const ratingActions = new Set(["rating", "rating-profile"]);
mutationActions.add("support-send");
const supportActions = new Set(["support-inbox", "support-send"]);
const likesActions = new Set(["profile-likes", "profile-like-set"]);
mutationActions.add("card-pin");
mutationActions.add("card-sell");
const collectorActions = new Set(["card-vault", "card-profile", "card-pin", "card-sell"]);
const usernameActions = new Set(["username-pin", "username-sell"]);
for (const action of usernameActions) mutationActions.add(action);
const usernameRollActions = new Set(["username-roll-state", "username-roll", "username-roll-save", "username-roll-sell"]);
for (const action of usernameRollActions) if (action !== "username-roll-state") mutationActions.add(action);
mutationActions.add("promo-redeem");
const numberOptionsActions = new Set(["number-main", "number-lock", "number-replace", "exclusive-reflash"]);
for (const action of numberOptionsActions) mutationActions.add(action);
const tagActions = new Set(["tags", "tag-visibility"]);
const albumActions = new Set(["album", "album-claim"]);
mutationActions.add("tag-visibility");
const starsActions = new Set(["stars-invoice", "stars-pass-invoice", "stars-status"]);

type LaunchState = {
  waiting: boolean;
  canPlay: boolean;
  opensAt: string;
  serverNow: string;
};
async function getLaunch(playerId: number | null): Promise<LaunchState> {
  const response = await fetch(projectUrl + "/rest/v1/rpc/telegram_test_launch_state", {
    method: "POST",
    headers: databaseHeaders,
    body: JSON.stringify({ p_telegram_id: playerId === null ? null : String(playerId) }),
  });
  const state = response.ok ? await response.json() : null;
  if (typeof state?.waiting !== "boolean") throw new Error("Test opening state is unavailable");
  return state;
}

Deno.serve(async (request) => {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/stars-webhook") || path.endsWith("/stars-setup")) {
    return stars.webhook(request, path.endsWith("/stars-setup"));
  }
  if (path.endsWith("/stars-refund")) return stars.refund(request, allowedOrigin);
  const origin = request.headers.get("Origin");
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Vary": "Origin" });
  if (allowedOrigin && origin === allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Headers", "content-type");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (!sessions || !adminSessions || !launchTickets || !allowedOrigin || !projectUrl || !serviceKey) return reply(503, { error: "Сервер игры ещё не настроен." });
  if (origin !== allowedOrigin) return reply(403, { error: "Этот адрес игры не разрешён." });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, { error: "Недопустимый запрос." });

  try {
    const reader = request.body?.getReader();
    if (!reader) return reply(400, { error: "Нет данных запроса." });
    const decoder = new TextDecoder();
    let text = "", size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 20000) {
        await reader.cancel();
        return reply(413, { error: "Запрос слишком большой." });
      }
      text += decoder.decode(value, { stream: true });
    }
    let body;
    try { body = JSON.parse(text + decoder.decode()); } catch {
      return reply(400, { error: "Некорректные данные запроса." });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400, { error: "Некорректный запрос." });
    if (body.action === "launch-status") return reply(200, await getLaunch(null));

    let playerId, telegramProfile, newToken = null;
    const ownerAdminLogin = body.action === "owner-admin-login";
    const ownerAdmin = ownerAdminLogin || body.action === "owner-admin";
    const codec = await (ownerAdmin ? adminSessions : sessions);
    if (body.action === "login" || ownerAdminLogin) {
      const player = !ownerAdminLogin && body.launchTicket
        ? await (await launchTickets).verify(body.launchTicket)
        : await verifyTelegramInitData(body.initData, botToken);
      if (!player) return reply(401, { error: "Вход не подтверждён. Открой игру заново из Telegram." });
      playerId = player.id;
      if (!ownerAdminLogin) telegramProfile = player;
      newToken = await codec.issue(playerId);
    } else {
      if (body.action !== "state" && !mutationActions.has(body.action) && !profileActions.has(body.action)
        && !storeActions.has(body.action) && !duelActions.has(body.action) && !marketActions.has(body.action)
        && !auctionActions.has(body.action) && !rentalActions.has(body.action) && !passActions.has(body.action)
        && !blackjackActions.has(body.action) && !ratingActions.has(body.action) && !supportActions.has(body.action)
        && !likesActions.has(body.action) && !collectorActions.has(body.action) && !tagActions.has(body.action)
        && !albumActions.has(body.action) && !usernameRollActions.has(body.action) && body.action !== "mythic-archive"
        && !starsActions.has(body.action) && body.action !== "asset-check" && body.action !== "owner-admin") {
        return reply(400, { error: "Действие неизвестно." });
      }
      playerId = await codec.verify(body.session);
      if (!playerId) return reply(401, { error: "Сессия закончилась. Открой игру заново из Telegram." });
    }

    const launch = await getLaunch(playerId);
    if (!launch.canPlay) return reply(423, { error: "Тест ещё не открыт.", launch,
      ...(telegramProfile ? { launchTicket: await (await launchTickets).issue(telegramProfile, launch.opensAt) } : {}) });

    const mutation = mutationActions.has(body.action);
    if (mutation && (typeof body.requestId !== "string" || !requestPattern.test(body.requestId))) {
      return reply(400, { error: "Нет идентификатора операции." });
    }
    if (starsActions.has(body.action)) {
      if (body.action === "stars-pass-invoice") {
        return reply(410, { error: "За пропуском обратись к владельцу.", contact: "https://t.me/pixelcode_lab" });
      }
      const invoice = body.action !== "stars-status";
      const id = invoice ? body.itemId : body.id;
      const validProduct = typeof id === "string" && requestPattern.test(id)
        && (!invoice || /^[0-9]{1,15}$/.test(String(body.revision)));
      if (!validProduct || (invoice && (body.accepted !== true || !["original", "preview"].includes(body.walletScope) ||
          typeof body.requestId !== "string" || !requestPattern.test(body.requestId)))) {
        return reply(400, { error: "Проверь предложение и условия оплаты." });
      }
      try {
        return reply(200, invoice ? await stars.invoice(String(playerId), {
          requestId: body.requestId, walletScope: body.walletScope,
          itemId: id, revision: body.revision,
        }) : await stars.status(String(playerId), id));
      } catch (error) {
        if (error instanceof Error && "conflict" in error) return reply(409, { error: error.message });
        return reply(503, { error: "Оплата в Telegram временно недоступна." });
      }
    }
    const scope = body.walletScope === "original" ? { walletScope: "original" } : {};
    const rating = ratingActions.has(body.action);
    const support = supportActions.has(body.action);
    const likes = likesActions.has(body.action);
    const collector = collectorActions.has(body.action);
    const usernames = usernameActions.has(body.action);
    const usernameRoll = usernameRollActions.has(body.action);
    const promo = body.action === "promo-redeem";
    const numberOptions = numberOptionsActions.has(body.action);
    const tags = tagActions.has(body.action);
    const album = albumActions.has(body.action);
    const mythicArchive = body.action === "mythic-archive";
    const assetCheck = body.action === "asset-check";
    if (ownerAdmin && !ownerAdminLogin && (typeof body.command !== "string" || !body.adminArgs ||
        typeof body.adminArgs !== "object" || Array.isArray(body.adminArgs))) {
      return reply(400, { error:"Выбери действие в админке." });
    }
    if (assetCheck && (typeof body.value !== "string" || body.value.length > 51)) {
      return reply(400, { error: "Проверь формат номера или юза." });
    }
    if (promo && (typeof body.code !== "string" || !/^[A-Z0-9А-ЯЁ_-]{2,20}$/iu.test(body.code.trim()))) {
      return reply(400, { error: "Промокод должен содержать от 2 до 20 символов." });
    }
    if (body.action === "card-profile" && (typeof body.profileId !== "string" || !requestPattern.test(body.profileId))) {
      return reply(400, { error: "Некорректный профиль." });
    }
    if (mythicArchive && body.after != null && (typeof body.after !== "string" || !/^\d{8,16}$/.test(body.after))) {
      return reply(400, { error: "Неверная страница архива." });
    }
    if (likes && ((body.profileId != null && (typeof body.profileId !== "string" || !requestPattern.test(body.profileId))) ||
        (body.action === "profile-like-set" && (body.profileId == null || typeof body.liked !== "boolean")))) {
      return reply(400, { error: "Недопустимый запрос лайка." });
    }
    if (body.action === "support-send" && (typeof body.message !== "string" || !body.message.trim() || body.message.length > 1600)) {
      return reply(400, { error: "Сообщение должно быть от 1 до 800 символов." });
    }
    if ((body.action === "rating-profile" && (typeof body.profileId !== "string" || !requestPattern.test(body.profileId))) ||
        (body.action === "rating" && body.after != null && (typeof body.after !== "string" || !requestPattern.test(body.after)))) {
      return reply(400, { error: "Некорректный запрос рейтинга." });
    }
    const args = body.action === "roll" ? { tariff:body.tariff, count:body.count,
        ...(body.roaming === undefined ? {} : { roaming:body.roaming }),
        ...(body.autoSell === undefined ? {} : { autoSell:body.autoSell }), ...scope }
      : body.action === "sell-many" ? { numberIds:body.numberIds, ...scope }
      : body.action === "buy-pack" ? { itemId:body.itemId, revision:body.revision, ...scope }
      : body.action === "buy-card" ? { itemId:body.itemId, currency:body.currency, expectedPrice:body.expectedPrice, ...scope }
      : body.action === "market-list" ? { numberId:body.numberId, price:body.price, ...scope }
      : body.action === "market-list-username" ? { usernameId:body.usernameId, price:body.price, ...scope }
      : body.action === "market-buy" ? { lotId:body.lotId, price:body.price, ...scope }
      : body.action === "market-cancel" ? { lotId:body.lotId, ...scope }
      : body.action === "auction-create" ? { assetId:body.assetId, assetKind:body.assetKind, start:body.start,
          step:body.step, duration:body.duration, buyout:body.buyout, ...scope }
      : body.action === "auction-bid" ? { lotId:body.lotId, amount:body.amount, ...scope }
      : body.action === "auction-buyout" || body.action === "auction-cancel" ? { lotId:body.lotId, ...scope }
      : body.action === "rent-create" ? { assetId:body.assetId, assetKind:body.assetKind, maxDays:body.maxDays,
          pricePerDay:body.pricePerDay, ...scope }
      : body.action === "rent-start" ? { lotId:body.lotId, days:body.days, ...scope }
      : body.action === "rent-cancel" || body.action === "rent-terminate" ? { lotId:body.lotId, ...scope }
      : body.action === "pass-queue" ? { level:body.level, track:body.track, ...scope }
      : body.action === "pass-use" || body.action === "pass-equip" ? { itemId:body.itemId, ...scope }
      : body.action === "pass-task" ? { taskId:body.taskId, ...scope }
      : body.action === "pass-levels" ? { levels:body.levels, ...scope }
      : body.action === "upgrade-play" ? { numberId:body.numberId, step:body.step, insured:body.insured,
          expectedNumber:body.expectedNumber, expectedRarity:body.expectedRarity, expectedPrice:body.expectedPrice, ...scope }
      : body.action === "blackjack-move" ? { move:body.move, revision:body.revision, bet:body.bet, table:body.table, ...scope }
      : body.action === "blackjack-state" ? scope
      : body.action === "save" || body.action === "sell" ? { numberId:body.numberId, ...scope } : {};
    const profile = profileActions.has(body.action);
    if (body.action === "link-profile" && (typeof body.code !== "string" || !/^[0-9a-f]{32}$/.test(body.code))) {
      return reply(400, { error: "Введи одноразовый код привязки профиля." });
    }
    const activation = body.action === "activate-original";
    const store = storeActions.has(body.action);
    const market = marketActions.has(body.action);
    const auction = auctionActions.has(body.action);
    const rental = rentalActions.has(body.action);
    const pass = passActions.has(body.action);
    const upgrade = body.action === "upgrade-play";
    const blackjack = blackjackActions.has(body.action);
    const duel = duelActions.has(body.action);
    if (duel && body.action !== "duel-lobby" &&
      (typeof body.duelId !== "string" || !requestPattern.test(body.duelId) ||
        (body.action !== "duel-cancel" && (typeof body.numberId !== "string" || !requestPattern.test(body.numberId))))) {
      return reply(400, { error: "Выбери доступный вызов и свой сохранённый номер." });
    }
    const rpc = telegramProfile ? "telegram_game_login" : activation ? "telegram_game_activate_original"
      : profile ? "telegram_game_profile" : store ? "telegram_game_store"
      : duel ? "telegram_game_duel" : market ? "telegram_game_market"
      : auction ? "telegram_game_auction" : rental ? "telegram_game_rental"
      : pass ? "telegram_game_pass" : upgrade ? "telegram_game_upgrade"
      : blackjack ? "telegram_game_blackjack" : rating ? "telegram_game_rating"
      : support ? "game_support_telegram" : likes ? "telegram_game_profile_likes"
      : collector ? "telegram_game_collector_cards" : usernames ? "telegram_game_usernames"
      : body.action === "skill-buy" ? "telegram_game_skill_buy" : usernameRoll ? "telegram_game_username_roll"
      : promo ? "telegram_game_redeem_promo" : numberOptions ? "telegram_game_number_options"
      : tags ? "telegram_game_tags" : album ? "telegram_game_album" : mythicArchive ? "telegram_game_mythic_archive"
      : assetCheck ? "telegram_game_asset_check"
      : ownerAdmin ? "telegram_owner_mobile_admin" : "telegram_game_action";
    const parameters = telegramProfile ? { p_id:String(telegramProfile.id),p_name:telegramProfile.name,
      p_username:telegramProfile.username,p_avatar_url:telegramProfile.avatarUrl,p_auth_date:telegramProfile.authDate }
      : activation ? { p_telegram_id: String(playerId) }
      : profile ? { p_telegram_id: String(playerId), p_code: body.action === "link-profile" ? body.code : null }
      : duel ? { p_telegram_id:String(playerId), p_action:body.action,
        p_duel_id:body.action === "duel-lobby" ? null : body.duelId,
        p_number_id:body.action === "duel-create" || body.action === "duel-join" ? body.numberId : null }
      : rating ? { p_telegram_id:String(playerId), p_action:body.action, p_args:{profileId:body.profileId,after:body.after,...scope} }
      : support ? { p_telegram_id:String(playerId), p_body:mutation ? body.message.trim() : null,
        p_request:mutation ? body.requestId : null }
      : likes ? { p_telegram_id:String(playerId), p_profile_id:body.profileId ?? null,
        p_liked:body.action === "profile-like-set" ? body.liked : null, p_scope:scope.walletScope ?? "preview" }
      : collector ? { p_telegram_id:String(playerId), p_action:body.action, p_request_id:mutation ? body.requestId : null,
        p_args:{profileId:body.profileId,cardId:body.cardId,pinned:body.pinned,expectedPayout:body.expectedPayout,...scope} }
      : usernames ? { p_telegram_id:String(playerId), p_action:body.action, p_request_id:body.requestId,
        p_args:body.action === "username-pin" ? {usernameId:body.usernameId,pinned:body.pinned,...scope}
          : {usernameIds:body.usernameIds,expectedCredit:body.expectedCredit,...scope} }
      : body.action === "skill-buy" ? {p_id:String(playerId),p_scope:scope.walletScope ?? "preview",p_skill:body.skill,p_rank:body.rank}
      : usernameRoll ? { p_telegram_id:String(playerId), p_action:body.action,
        p_request_id:mutation ? body.requestId : null, p_args:{usernameId:body.usernameId,count:body.count,...scope} }
      : promo ? { p_telegram_id:String(playerId), p_action:body.action, p_request_id:body.requestId,
        p_args:{code:body.code.trim().toUpperCase(),...scope} }
      : numberOptions ? { p_telegram_id:String(playerId), p_action:body.action, p_request_id:body.requestId,
        p_args:body.action === "number-main" ? {numberId:body.numberId,...scope}
          : body.action === "number-replace" ? {numberId:body.numberId,expectedNumber:body.expectedNumber,expectedPrice:body.expectedPrice,...scope}
          : body.action === "exclusive-reflash" ? {numberId:body.numberId,serial:body.serial,expectedSerial:body.expectedSerial,...scope}
          : {numberIds:body.numberIds,locked:body.locked,...scope} }
      : tags ? { p_telegram_id:String(playerId), p_action:body.action, p_request_id:mutation ? body.requestId : null,
        p_args:{tagKey:body.tagKey,shown:body.shown,...scope} }
      : album ? { p_id:String(playerId), p_action:body.action, p_args:{setKey:body.setKey,...scope} }
      : mythicArchive ? { p_after:body.after ?? null }
      : assetCheck ? { p_telegram_id:String(playerId), p_args:{kind:body.kind,value:body.value,...scope} }
      : ownerAdmin ? { p_telegram_id:String(playerId), p_command:ownerAdminLogin ? "identify" : body.command,
        p_args:ownerAdminLogin ? {} : body.adminArgs }
      : { p_telegram_id: String(playerId), ...(store || market || auction || rental || pass || upgrade || blackjack ? {} : { p_name: null }), p_action: body.action,
        p_request_id: mutation ? body.requestId : null, p_args: args };
    const db = await fetch(projectUrl + "/rest/v1/rpc/" + rpc, {
      method: "POST",
      headers: databaseHeaders,
      body: JSON.stringify(parameters)
    });
    const data = await db.json();
    if (!db.ok) {
      if (ownerAdmin && data?.code === "42501") return reply(403, { error:data.message || "Недостаточно прав доступа." });
      if (ownerAdmin && data?.code === "23505") return reply(409, { error:"Такой предмет уже выдан или занят." });
      if (data?.code === "P0001" || data?.code === "22023") return reply(409, { error:data.message });
      console.error("telegram-game database request failed", db.status, data?.code);
      return reply(503, { error:"Сервер игры временно недоступен." });
    }
    return reply(200, newToken ? { ...data, session:newToken } : support ? { messages:data } : data);
  } catch {
    return reply(503, { error:"Сервер игры временно недоступен." });
  }
});
