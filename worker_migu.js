
import crypto from "node:crypto";
import channelData from "./channels.json" with { type: "json" };

// 从 channels.json 读取频道配置
const CHANNELS = Object.fromEntries(
  Object.entries(channelData).map(([group, items]) => [
    group,
    items.map(item => [item.name, String(item.pID)])
  ])
);

const md5 = s =>
  crypto.createHash("md5").update(s, "utf8").digest("hex");

function getDateString(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

function getddCalcu720p(puData, programId) {
  if (!puData) return "";

  const keys = "cdabyzwxkl";
  const dd = [];

  for (let i = 0; i < puData.length / 2; i++) {
    dd.push(puData[puData.length - i - 1]);
    dd.push(puData[i]);

    switch (i) {
      case 1:
        dd.push("v");
        break;
      case 2:
        dd.push(keys[parseInt(getDateString(new Date())[2], 10)]);
        break;
      case 3:
        dd.push(keys[programId[6]]);
        break;
      case 4:
        dd.push("a");
        break;
    }
  }

  return dd.join("");
}

function getddCalcuURL720p(puDataURL, programId) {
  if (!puDataURL || !programId) return "";

  const puData = puDataURL.split("&puData=")[1];
  if (!puData) return "";

  const ddCalcu = getddCalcu720p(puData, programId);

  return `${puDataURL}&ddCalcu=${ddCalcu}&sv=10004&ct=android`;
}

async function getAndroidURL720p(pid) {
  const timestamp = Date.now().toString();
  const appVersion = "2600034600";
  const appVer8 = appVersion.slice(0, 8);

  const salt =
    String(Math.floor(Math.random() * 1000000)).padStart(6, "0") + "25";

  const md = md5(timestamp + pid + appVer8);
  const suffix =
    "2cac4f2c6c3346a5b34e085725ef7e33migu" + salt.slice(0, 4);

  const sign = md5(md + suffix);

  const headers = {
    AppVersion: appVersion,
    TerminalId: "android",
    "X-UP-CLIENT-CHANNEL-ID":
      appVersion + "-99000-201600010010028",
    "User-Agent":
      "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36"
  };

  const baseURL =
    "https://play.miguvideo.com/playurl/v1/play/playurl";

  const params =
    `?sign=${sign}&rateType=3&contId=${pid}` +
    `&timestamp=${timestamp}&salt=${salt}` +
    "&flvEnable=true&super4k=true&h265N=true" +
    "&4kvivid=true&2Kvivid=true&vivid=2";

  const resp = await fetch(baseURL + params, {
    headers,
    signal: AbortSignal.timeout(15000)
  });

  if (!resp.ok) {
    throw new Error(`咪咕接口 HTTP ${resp.status}`);
  }

  const respData = await resp.json();

  const url =
    respData.body?.urlInfo?.url || null;

  if (!url) {
    console.log("没有获取到播放地址:", pid);
    return null;
  }

  return getddCalcuURL720p(url, pid);
}

// 获取全部频道并生成两种播放列表
async function buildPlaylists() {
  const txt = [];
  const m3u = ["#EXTM3U"];
  let total = 0;

  for (const [group, list] of Object.entries(CHANNELS)) {
    txt.push(`${group},#genre#`);

    for (const [name, pid] of list) {
      try {
        const url = await getAndroidURL720p(pid);

        if (url) {
          txt.push(`${name},${url}`);
          m3u.push(
            `#EXTINF:-1 group-title="${group}",${name}`
          );
          m3u.push(url);

          total++;
          console.log("OK:", name);
        } else {
          console.log("FAIL:", name);
        }
      } catch (error) {
        console.log("ERROR:", name, error.message);
      }

      await new Promise(resolve => setTimeout(resolve, 600));
    }
  }

  if (total === 0) {
    throw new Error("没有获取到任何有效频道，保留旧播放列表");
  }

  return {
    txt: txt.join("\n"),
    m3u: m3u.join("\n"),
    total
  };
}

// 定时任务：更新 Cloudflare KV
async function refreshPlaylists(env) {
  if (!env.PLAYLISTS) {
    throw new Error("缺少 PLAYLISTS KV 绑定");
  }

  const result = await buildPlaylists();

  await env.PLAYLISTS.put("live.txt", result.txt);
  await env.PLAYLISTS.put("live.m3u", result.m3u);
  await env.PLAYLISTS.put(
    "updated_at",
    new Date().toISOString()
  );

  console.log("播放列表更新成功，频道数量:", result.total);
}

export default {
  async scheduled(event, env, ctx) {
    await refreshPlaylists(env);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/health") {
      return new Response("migu worker is running", {
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }

    if (path !== "/live.txt" && path !== "/live.m3u") {
      return new Response(
        "Migu Worker\n/live.txt\n/live.m3u\n/health",
        { status: 200 }
      );
    }

    if (!env.PLAYLISTS) {
      return new Response("PLAYLISTS KV 未配置", {
        status: 500
      });
    }

    const key = path.substring(1);
    const content = await env.PLAYLISTS.get(key);

    if (!content) {
      return new Response(
        "播放列表尚未生成，请等待首次定时任务运行。",
        { status: 503 }
      );
    }

    return new Response(content, {
      headers: {
        "Content-Type":
          key === "live.m3u"
            ? "audio/x-mpegurl; charset=utf-8"
            : "text/plain; charset=utf-8",
        "Cache-Control": "no-cache"
      }
    });
  }
};
