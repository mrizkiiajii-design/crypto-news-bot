require("dotenv").config();

const { Client, GatewayIntentBits, EmbedBuilder } = require("discord.js");
const Parser = require("rss-parser");
const fs = require("fs");
const translate = require("@iamtraction/google-translate");

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const parser = new Parser();

const TOKEN = process.env.DISCORD_TOKEN;
const CHANNEL_ID = process.env.CHANNEL_ID || "1468846958155399248";
const CHECK_INTERVAL = 1 * 60 * 1000;
const HISTORY_FILE = "posted-news.json";
const MAX_HISTORY = 200;
const MAX_TEXT_LENGTH = 3800;
const MAX_NEWS_AGE_MINUTES = 15;

const FEEDS = [
  {
    name: "CoinDesk",
    url: "https://www.coindesk.com/arc/outboundfeeds/rss/"
  },
  {
    name: "Cointelegraph",
    url: "https://cointelegraph.com/rss"
  }
];

console.log("START BOT");

if (!TOKEN) {
  console.error("DISCORD_TOKEN belum di-set di file .env");
  process.exit(1);
}

function loadPostedLinks() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return [];
    const raw = fs.readFileSync(HISTORY_FILE, "utf8").trim();
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error("Gagal baca posted-news.json:", err.message);
    return [];
  }
}

function savePostedLinks(links) {
  try {
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(links, null, 2), "utf8");
  } catch (err) {
    console.error("Gagal simpan posted-news.json:", err.message);
  }
}

function cleanText(text) {
  if (!text) return "Tidak ada isi";

  return String(text)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function dedupeSentences(text) {
  const sentences = cleanText(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set();
  const unique = [];

  for (const sentence of sentences) {
    const key = sentence.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(sentence);
    }
  }

  return unique.join(" ");
}

function truncateText(text, max = MAX_TEXT_LENGTH) {
  if (!text) return "";
  if (text.length <= max) return text;
  return text.slice(0, max).trim() + "...";
}

async function translateToIndo(text) {
  try {
    const res = await translate(text, { to: "id" });
    return res.text;
  } catch (err) {
    console.log("Translate gagal, pakai original");
    return text;
  }
}

function splitIntoParagraphs(text) {
  const cleaned = cleanText(text);

  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length <= 3) return cleaned;

  const paragraphs = [];
  let current = "";

  for (const sentence of sentences) {
    if ((current + " " + sentence).length > 800) {
      paragraphs.push(current.trim());
      current = sentence;
    } else {
      current += (current ? " " : "") + sentence;
    }
  }

  if (current.trim()) {
    paragraphs.push(current.trim());
  }

  return paragraphs.slice(0, 5).join("\n\n");
}

function detectSentiment(text) {
  const lower = String(text || "").toLowerCase();

  const bullishWords = [
    "rally", "surge", "gain", "bullish", "breakout", "rise", "uptrend",
    "strong", "positive", "growth", "record high", "increase",
    "melonjak", "naik", "menguat", "rebound", "optimis",
    "positif", "pertumbuhan", "kenaikan", "mendorong harga"
  ];

  const bearishWords = [
    "drop", "fall", "decline", "bearish", "sell-off", "crash", "downtrend",
    "weak", "negative", "loss", "decrease", "slump", "dip",
    "turun", "melemah", "anjlok", "jatuh", "penurunan",
    "negatif", "rugi", "tekanan jual", "koreksi",
    "lawsuit", "charges", "illegal", "fraud", "investigation",
    "sued", "criminal", "ban", "penalty", "regulatory pressure",
    "tuntutan", "gugatan", "ilegal", "kasus pidana", "pelanggaran", "tekanan regulasi"
  ];

  let bull = 0;
  let bear = 0;

  for (const word of bullishWords) {
    if (lower.includes(word)) bull++;
  }

  for (const word of bearishWords) {
    if (lower.includes(word)) bear++;
  }

  if (bear >= bull + 1) {
    return { label: "🔴 Bearish", color: 0xff3d00 };
  }

  if (bull >= bear + 2) {
    return { label: "🟢 Bullish", color: 0x00c853 };
  }

  return { label: "🟡 Netral", color: 0xffc107 };
}

function getSentimentInsight(sentimentLabel) {
  if (sentimentLabel.includes("Bullish")) {
    return "Potensi kenaikan harga masih terbuka jika momentum positif dan minat pasar terus berlanjut.";
  }

  if (sentimentLabel.includes("Bearish")) {
    return "Tekanan jual atau risiko negatif masih dominan, jadi perlu waspada terhadap tekanan lanjutan di pasar.";
  }

  return "Pasar masih cenderung stabil dan belum menunjukkan arah dominan yang benar-benar kuat.";
}

function getBestImage(news) {
  if (news.enclosure && news.enclosure.url) {
    return news.enclosure.url;
  }

  if (
    news["media:content"] &&
    Array.isArray(news["media:content"]) &&
    news["media:content"][0]?.$?.url
  ) {
    return news["media:content"][0].$.url;
  }

  if (
    news["media:thumbnail"] &&
    Array.isArray(news["media:thumbnail"]) &&
    news["media:thumbnail"][0]?.$?.url
  ) {
    return news["media:thumbnail"][0].$.url;
  }

  const content = news.content || "";
  const imgMatch = content.match(/<img[^>]+src="([^"]+)"/i);
  if (imgMatch && imgMatch[1]) {
    return imgMatch[1];
  }

  return null;
}

function getPublishedDate(news) {
  const raw = news.isoDate || news.pubDate;
  if (!raw) return null;

  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function isFreshNews(news) {
  const publishedDate = getPublishedDate(news);
  if (!publishedDate) return false;

  const now = Date.now();
  const ageMs = now - publishedDate.getTime();
  const maxAgeMs = MAX_NEWS_AGE_MINUTES * 60 * 1000;

  return ageMs >= 0 && ageMs <= maxAgeMs;
}

function buildDescription(body, sourceName) {
  return `🌐 **Sumber:** ${sourceName}\n\n${body}`;
}

async function sendNewsEmbed(channel, feedSource, news) {
  const texts = [
    news.content,
    news.summary,
    news.contentSnippet
  ].filter(Boolean);

  let originalText = texts.join(" ");
  originalText = dedupeSentences(originalText);

  if (!originalText.trim()) {
    originalText = "Tidak ada isi";
  }

  originalText = cleanText(originalText);

  let translatedText = await translateToIndo(originalText);
  translatedText = cleanText(translatedText);
  translatedText = dedupeSentences(translatedText);
  translatedText = splitIntoParagraphs(translatedText);
  translatedText = truncateText(translatedText, MAX_TEXT_LENGTH);

  const title = news.title || "Untitled";
  const link = news.link || null;
  const imageUrl = getBestImage(news);
  const publishedDate = getPublishedDate(news);
  const sentiment = detectSentiment(`${title} ${originalText} ${translatedText}`);

  const embed = new EmbedBuilder()
    .setTitle(title.length > 250 ? `${title.slice(0, 250)}...` : title)
    .setDescription(buildDescription(translatedText, feedSource.name))
    .setColor(sentiment.color)
    .addFields(
      {
        name: "📊 Sentimen Pasar",
        value: sentiment.label,
        inline: true
      },
      {
        name: "⚡ Insight",
        value: getSentimentInsight(sentiment.label),
        inline: false
      }
    );

  if (link) embed.setURL(link);
  if (publishedDate) embed.setTimestamp(publishedDate);
  if (imageUrl) embed.setImage(imageUrl);

  await channel.send({ embeds: [embed] });
}

async function checkAndSendNews() {
  try {
    const postedLinks = loadPostedLinks();
    let updatedLinks = [...postedLinks];
    const candidates = [];

    for (const feedSource of FEEDS) {
      try {
        const feed = await parser.parseURL(feedSource.url);
        const items = Array.isArray(feed.items) ? feed.items : [];

        if (items.length === 0) {
          console.log(`Tidak ada berita dari ${feedSource.name}`);
          continue;
        }

        for (const item of items) {
          if (!item.link) continue;
          if (postedLinks.includes(item.link)) continue;
          if (!isFreshNews(item)) continue;

          const publishedDate = getPublishedDate(item);
          if (!publishedDate) continue;

          candidates.push({
            feedSource,
            news: item,
            publishedDate
          });
        }
      } catch (err) {
        console.error(`Error feed ${feedSource.name}:`, err.message);
      }
    }

    if (candidates.length === 0) {
      console.log("Tidak ada berita baru yang fresh dari semua source");
      return;
    }

    candidates.sort((a, b) => a.publishedDate - b.publishedDate);
    const picked = candidates[0];

    const channel = await client.channels.fetch(CHANNEL_ID);
    await sendNewsEmbed(channel, picked.feedSource, picked.news);

    updatedLinks.push(picked.news.link);

    if (updatedLinks.length > MAX_HISTORY) {
      updatedLinks = updatedLinks.slice(-MAX_HISTORY);
    }

    savePostedLinks(updatedLinks);

    console.log(`Berita terkirim dari ${picked.feedSource.name}: ${picked.news.title}`);
  } catch (err) {
    console.error("Error utama:", err.message);
  }
}

client.once("ready", async () => {
  console.log(`Bot jalan: ${client.user.tag}`);

  await checkAndSendNews();

  setInterval(async () => {
    await checkAndSendNews();
  }, CHECK_INTERVAL);
});

client.login(TOKEN);