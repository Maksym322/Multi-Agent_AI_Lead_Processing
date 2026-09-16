#!/usr/bin/env node
/**
 * Deterministic synthetic lead generator for the M8 benchmark.
 * Seeded PRNG -> the exact same 500 leads on every machine, every run:
 * "benchmark reproducible from repo" is literal.
 *
 * Usage: node scripts/generate-synthetic-leads.js [count] [seed]
 * Writes eval/synthetic_500.jsonl. Also exported as generate(count, seed).
 *
 * Distribution: purchase 45% / support 20% / spam 17% / other 10% / wholesale 8%
 * Languages: uk 55% / ru 30% / en 15%. Edge cases mixed in deliberately:
 * transliteration, mixed uk/ru, empty subjects, emoji, long bodies, no email.
 */
const fs = require("fs");
const path = require("path");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCTS = ["Jordan 4 Thunder", "Jordan 1 Mid", "New Balance 550", "New Balance 2002R", "Nike Dunk Low Panda", "Adidas Samba OG", "Salomon XT-6", "Nike Air Force 1", "Asics Gel-Kayano 14", "Yeezy 350", "Puma Suede", "Converse Chuck 70"];
const CITIES = ["Києва", "Львова", "Одеси", "Харкова", "Дніпра", "Тернополя", "Вінниці", "Полтави", "Ужгорода", "Черкас"];
const NAMES = {
  uk: ["Іван", "Оля", "Дмитро", "Марія", "Артем", "Світлана", "Богдан", "Наталя", "Олексій", "Юлія"],
  ru: ["Сергей", "Анна", "Павел", "Ольга", "Максим", "Дарья", "Игорь", "Виктория", "Кирилл", "Никита"],
  en: ["Alex", "Emma", "Chris", "Kate", "Tom", "Marta", "Jan", "Danylo", "Vlad", "Andrei"],
};

const T = {
  purchase: {
    uk: [
      (v) => `Чи є ${v.p} у ${v.s} розмірі?`,
      (v) => `Добрий день! Хочу купити ${v.p}, розмір ${v.s}. Як оформити замовлення?`,
      (v) => `Скільки коштує ${v.p} і доставка до ${v.city}?`,
      (v) => `Є в наявності ${v.p}? Потрібно на подарунок до вихідних`,
      (v) => `Підкажіть по ${v.p} — які розміри лишились?`,
      (v) => `${v.p} у ${v.s} — яка актуальна ціна?`,
    ],
    ru: [
      (v) => `Здравствуйте, есть ли ${v.p} в ${v.s} размере?`,
      (v) => `Сколько стоит ${v.p} с доставкой? Хочу заказать сегодня`,
      (v) => `Подскажите по размерной сетке — обычно ношу ${v.s}, какой брать в ${v.p}?`,
      (v) => `Нужны кроссовки для зала до 5000 грн, что посоветуете?`,
      (v) => `Заказывала у вас раньше, хочу еще ${v.p}, размер ${v.s}`,
    ],
    en: [
      (v) => `Hi, do you have the ${v.p} in EU${v.s}?`,
      (v) => `What's the price for ${v.p}? Do you ship abroad?`,
      (v) => `Looking for a gift, size EU${v.s}, budget 6000 UAH — recommendations?`,
      (v) => `Any ${v.p} left in stock? Size EU${v.s}`,
    ],
  },
  support: {
    uk: [
      (v) => `Замовлення #${v.o} досі не приїхало, ТТН не трекається вже ${v.d} дні`,
      (v) => `Прийшли ${v.p}, але розмір замалий. Як обміняти?`,
      (v) => `Гроші списались, а підтвердження замовлення #${v.o} не прийшло`,
      (v) => `Як змінити адресу доставки для замовлення #${v.o}?`,
    ],
    ru: [
      (v) => `Где мой заказ #${v.o}? Оплатил ${v.d} дней назад, тишина`,
      (v) => `Хочу вернуть заказ #${v.o}, не подошли по полноте`,
      (v) => `Заказ пришел без коробки, это нормально??`,
    ],
    en: [
      (v) => `My order #${v.o} arrived with a defect, need a replacement`,
      (v) => `The tracking link for order #${v.o} doesn't work, please help`,
    ],
  },
  wholesale: {
    uk: [
      (v) => `Цікавить опт від ${v.q} пар щомісяця, є прайс для B2B?`,
      (v) => `Ми магазин з ${v.city}, хочемо співпрацю по кросівках`,
    ],
    ru: [(v) => `Интересует опт, партии от ${v.q} пар. Какие условия?`],
    en: [
      (v) => `We're a retailer interested in bulk purchasing, ${v.q}+ pairs monthly. Terms?`,
      (v) => `Do you offer dropshipping partnerships?`,
    ],
  },
  spam: {
    uk: [
      () => `Вітаю! Ваш сайт не в топі Google. Виведемо у ТОП-3 за 2 місяці, аудит безкоштовно`,
      () => `Розсилка комерційних пропозицій по базі 100к email — від 999 грн`,
    ],
    ru: [
      () => `Продвижение вашего магазина в Instagram, кейсы с ROI 400%. Ответьте на письмо`,
      () => `Предлагаем бухгалтерское сопровождение, первый месяц бесплатно`,
    ],
    en: [
      () => `Boost your Shopify sales by 300% with our AI marketing agency. Book a free call`,
      () => `Exclusive token launch next week, early investors get 10x. Limited spots`,
      () => `Buy high-quality backlinks, DA 50+, from $5 per link`,
    ],
  },
  other: {
    uk: [
      () => `Привіт! Пишу диплом про e-commerce, можна кілька питань про ваш магазин?`,
      () => `Дуже дякую за замовлення, все супер! Ви молодці`,
    ],
    ru: [() => `Здравствуйте! Ищу работу, опыт в продажах кроссовок. Есть вакансии?`],
    en: [
      () => `Hi! I run a sneaker blog, would love to review your store — no payment needed`,
      () => `What are your Black Friday plans? Asking for a deals site I run`,
    ],
  },
};

const INTENT_DIST = [["purchase", 0.45], ["support", 0.2], ["spam", 0.17], ["other", 0.1], ["wholesale", 0.08]];
const LANG_DIST = [["uk", 0.55], ["ru", 0.3], ["en", 0.15]];

function weighted(rnd, dist) {
  const r = rnd();
  let acc = 0;
  for (const [k, w] of dist) { acc += w; if (r <= acc) return k; }
  return dist[dist.length - 1][0];
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];

// crude uk->latin transliteration for the edge case
function translit(s) {
  const map = { а: "a", б: "b", в: "v", г: "h", д: "d", е: "e", є: "ye", ж: "zh", з: "z", и: "y", і: "i", ї: "yi", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "yu", я: "ya" };
  return s.toLowerCase().split("").map((c) => map[c] ?? c).join("");
}

function generate(count = 500, seed = 42) {
  const rnd = mulberry32(seed);
  const leads = [];
  for (let i = 0; i < count; i++) {
    const intent = weighted(rnd, INTENT_DIST);
    const lang = weighted(rnd, LANG_DIST);
    const v = {
      p: pick(rnd, PRODUCTS),
      s: 36 + Math.floor(rnd() * 11) + (rnd() < 0.2 ? 0.5 : 0),
      city: pick(rnd, CITIES),
      o: 1000 + Math.floor(rnd() * 900),
      d: 2 + Math.floor(rnd() * 8),
      q: 20 + Math.floor(rnd() * 80),
    };
    let body = pick(rnd, T[intent][lang])(v);

    // deliberate edge cases (deterministic rates)
    const roll = rnd();
    if (lang === "uk" && roll < 0.02) body = translit(body); // transliterated uk
    else if (lang === "uk" && roll < 0.05) body += " И сколько по цене выйдет?"; // mixed uk/ru
    if (rnd() < 0.1) body += " 🙏";
    if (rnd() < 0.02) body += " " + "Додатковий контекст про мої вподобання. ".repeat(20);

    const name = pick(rnd, NAMES[lang]);
    const noEmail = rnd() < 0.1 && intent !== "spam";
    const email = noEmail ? "" : `${translit(name).replace(/[^a-z]/g, "") || "user"}${Math.floor(rnd() * 999)}@${rnd() < 0.6 ? "gmail.com" : "ukr.net"}`;

    const eRoll = rnd();
    const enrichment =
      eRoll < 0.02 ? null // degraded fixture
      : eRoll < 0.1 ? { is_customer: true, orders_count: 4 + Math.floor(rnd() * 6), ltv: 12000 + Math.floor(rnd() * 25000), last_order_at: "2026-05-01T10:00:00Z", tags: ["vip"] }
      : eRoll < 0.22 ? { is_customer: true, orders_count: 1 + Math.floor(rnd() * 2), ltv: 2000 + Math.floor(rnd() * 6000), last_order_at: "2026-06-01T10:00:00Z", tags: ["repeat"] }
      : { is_customer: false, orders_count: 0, ltv: 0, last_order_at: null, tags: [] };

    leads.push({
      id: `syn-${String(i + 1).padStart(4, "0")}`,
      channel: rnd() < 0.6 ? "webhook" : "gmail",
      contact: { email, name: noEmail ? "" : name },
      message: { subject: rnd() < 0.4 ? "" : body.split(/[,.!?]/)[0].slice(0, 40), body },
      enrichment,
      _intended: intent, // generator's ground-truth hint (benchmark sanity only, not an eval label)
    });
  }
  return leads;
}

module.exports = { generate };

if (require.main === module) {
  const count = parseInt(process.argv[2] || "500", 10);
  const seed = parseInt(process.argv[3] || "42", 10);
  const leads = generate(count, seed);
  const out = path.join(__dirname, "..", "eval", "synthetic_500.jsonl");
  fs.writeFileSync(out, leads.map((l) => JSON.stringify(l)).join("\n") + "\n");
  console.log(`wrote ${leads.length} synthetic leads (seed ${seed}) -> ${path.relative(process.cwd(), out)}`);
}
