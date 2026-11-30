#!/usr/bin/env node
// atalay/getir-surucu.mjs - atalay.one yemek sistemi için Getir Çarşı sürücüsü (atalay.one docs/yemek.md → Getir).
//
// Getir Yemek 2026 sonunda Trendyol Go'ya taşındı (getir.com/yemek → tgoyemek.com/restoranlar?ref=getir); yemek
// tarafı tgo-surucu.mjs'tedir. Bu sürücü yalnız Getir Çarşı'yı (mahalle marketi, manav, kasap, şarküteri) sürer.
//
// İstekler kalıcı tarayıcıda getir.com sekmesinin içinden, sitenin kendi çağırdığı uçlara, insan hızında atılır;
// kimlik bilgisi hiçbir dosyaya yazılmaz. Arama ve dükkân menüsü girişsiz çalışır (konum: Kaan'ın adresi).
// Sepet Kaan'ın Getir girişini ister. Ödeme bu sürücüde yoktur: onaylanan sepet Getir uygulamasından tamamlanır.
// Çıktı stdout'a tek satır JSON: {"ok":true,...} ya da {"ok":false,"hata":"<kod>","mesaj":"..."}.
//
//   node getir-surucu.mjs durum
//   node getir-surucu.mjs ara --sorgu yoğurt
//   node getir-surucu.mjs dukkan --dukkan <id> [--sorgu yoğurt]
//   node getir-surucu.mjs sepet --dukkan <id> --kalemler '[{"ad":"...","adet":1}]'
//   node getir-surucu.mjs bosalt
//   node getir-surucu.mjs siparis-durum [--siparis-no <id>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const TARAYICI = process.env.YEMEK_TARAYICI_DIZIN || path.join(HOME, 'projects/atl/services/tarayici');
// Kaan'ın teslimat konumu (Ev, Küçükbakkalköy / Ataşehir). Getir girişi açılınca seçili adresin konumu kullanılır.
const KONUM = (process.env.GETIR_KONUM || '40.99251,29.12698').split(',').map(Number);
const CARSI_API = 'https://locals-web-api-gateway.artisan.getirapi.com';
const AUTH_API = 'https://getir-auth-api-gateway.getirapi.com';

const komut = process.argv[2] || '';
const arg = (k, d = null) => {
  const i = process.argv.indexOf('--' + k);
  return i > 0 && process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d;
};
const yaz = (v) => process.stdout.write(JSON.stringify(v) + '\n');
const bekle = (min = 700, max = 1800) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

class SurucuHatasi extends Error {
  constructor(kod, mesaj, ek = {}) { super(mesaj); this.kod = kod; this.ek = ek; }
}

export const normal = (s) => String(s ?? '')
  .toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i')
  .replace(/[^a-z0-9]+/g, ' ').trim();

export const dukkanKimligi = (s) => {
  const id = String(s ?? '').trim();
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new SurucuHatasi('gecersiz', '--dukkan Getir Çarşı kimliği (24 haneli) olmalı; önce ara');
  return id.toLowerCase();
};

// Dükkân araması cevabını sade satırlara çevirir (sınamalar bu işleve sabit veriyle bakar).
export function dukkanlariSadelestir(veri, urunSiniri = 6) {
  return (veri?.shops || []).map((d) => ({
    id: d.id,
    ad: d.name,
    tur: (d.cuisines || []).map((c) => c.name).filter(Boolean).join(', ') || null,
    puan: d.ratingPoint != null ? Number(d.ratingPoint) : null,
    teslimat: d.deliveryFee ?? d.deliveryFeeText ?? null,
    min_sepet: d.minBasketSize?.value ?? null,
    urunler: (d.searchedProducts || []).slice(0, urunSiniri).map(urunSade),
  }));
}

export function urunSade(u) {
  return {
    id: u.productId ?? u.id,
    ad: u.name,
    fiyat: typeof u.price === 'number' ? u.price : null,
    ustu_cizili: typeof u.struckPrice === 'number' ? u.struckPrice : null,
    miktar: u.shortDescription || null,
  };
}

// Sitenin kendi uçlarına sayfanın içinden istek. getir.com kökeninden giden istek CORS'tan geçer; özel başlık
// eklenmez (x-domain-type önuçuşta reddediliyor, 30.11.2026).
async function istek(sayfa, url, govde = null) {
  const c = await sayfa.evaluate(async ({ url, govde }) => {
    try {
      const r = await fetch(url, {
        method: govde ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'accept-language': 'tr' },
        body: govde ? JSON.stringify(govde) : undefined,
      });
      return { s: r.status, t: await r.text() };
    } catch (e) { return { s: 0, t: String(e?.message || e) }; }
  }, { url, govde });
  let j = null;
  try { j = JSON.parse(c.t); } catch { /* aşağıda */ }
  if (c.s === 0) throw new SurucuHatasi('baglanti', 'Getir uçlarına ulaşılamadı: ' + c.t.slice(0, 160));
  if (!j || (j.result && j.result.code && j.result.code !== 0) || c.s >= 400) {
    const mesaj = j?.result?.message || j?.message || ('HTTP ' + c.s);
    throw new SurucuHatasi(c.s === 401 || c.s === 403 ? 'giris_gerekli' : 'getir', 'Getir: ' + String(mesaj).slice(0, 200));
  }
  return j.data ?? j;
}

// Sayfa yalnız istekleri getir.com kökeninden atmak için açılır. Açılışta site kendi /v1/token yenilemesini yapar:
// 200 dönerse Kaan girişlidir (girişsizde 400).
async function getirSekmesi(baglam) {
  const sayfa = await baglam.newPage();
  let jeton = null;
  sayfa.on('response', (r) => { if (r.url().startsWith(AUTH_API + '/v1/token')) jeton = r.status(); });
  let son;
  for (let deneme = 1; deneme <= 2; deneme++) {
    try {
      await sayfa.goto('https://getir.com/carsi/', { waitUntil: 'commit', timeout: 60_000 });
      await sayfa.waitForLoadState('domcontentloaded', { timeout: 20_000 }).catch(() => {});
      son = null;
      break;
    } catch (e) { son = e; await bekle(2000, 4000); }
  }
  if (son) throw new SurucuHatasi('zaman_asimi', 'getir.com açılamadı (makine yoğun olabilir): ' + String(son?.message || son).split('\n')[0].slice(0, 160));
  for (let i = 0; i < 16 && jeton === null; i++) await bekle(400, 600);
  sayfa.girisli = jeton === 200;
  await bekle(800, 1500);
  return sayfa;
}

function girisGerekli(sayfa) {
  if (!sayfa.girisli) {
    throw new SurucuHatasi('giris_gerekli', 'Getir oturumu kapalı: kalıcı tarayıcıda getir.com girişi gerekli (telefon + SMS kodu, Kaan)');
  }
}

async function calistir(baglam, acilanlar) {
  const sayfa = await getirSekmesi(baglam);
  acilanlar.push(sayfa);
  const konum = { lat: KONUM[0], lon: KONUM[1] };

  switch (komut) {
    case 'durum':
      return { girisli: sayfa.girisli, adres: sayfa.girisli ? 'Getir hesabındaki seçili adres' : `konum ${konum.lat},${konum.lon}` };

    case 'ara': {
      const sorgu = String(arg('sorgu', '')).trim().slice(0, 80);
      if (!sorgu) throw new SurucuHatasi('gecersiz', '--sorgu gerekli');
      const veri = await istek(sayfa, CARSI_API + '/v2/search', {
        enableBestPriceSorting: false, listingSize: 6, shopSize: 10, searchText: sorgu, location: konum,
      });
      return { dukkanlar: dukkanlariSadelestir(veri), adres: `konum ${konum.lat},${konum.lon}`, girisli: sayfa.girisli };
    }

    case 'dukkan': {
      const id = dukkanKimligi(arg('dukkan'));
      const sorgu = String(arg('sorgu', '')).trim().slice(0, 80);
      const bilgi = await istek(sayfa, `${CARSI_API}/shops/${id}?lat=${konum.lat}&lon=${konum.lon}`);
      const d = bilgi.shop || bilgi;
      await bekle();
      const liste = await istek(sayfa, `${CARSI_API}/v2/search/shops/${id}/products`, { searchText: sorgu, skip: 0, limit: 30 });
      return {
        dukkan: {
          id: d.id, ad: d.name, puan: d.ratingPoint != null ? Number(d.ratingPoint) : null,
          acik: d.openClosedTime || null, teslimat: d.deliveryFee || null, min_sepet: d.minBasketSize?.value || null,
        },
        urunler: (liste.listings || liste.products || []).map(urunSade),
      };
    }

    case 'sepet': {
      dukkanKimligi(arg('dukkan'));
      girisGerekli(sayfa);
      // Girişli sepet uçları (current-artisan-order) Kaan'ın ilk girişinde canlı izlenip yazılacak; o güne kadar sepet
      // tahminle kurulmaz.
      throw new SurucuHatasi('dogrulanmadi', 'Getir Çarşı sepeti girişten sonra ilk canlı denemeyle bağlanacak; şimdilik sepet Getir uygulamasından');
    }

    case 'bosalt':
      if (!sayfa.girisli) return { sepet: { bos: true } };
      throw new SurucuHatasi('dogrulanmadi', 'Getir Çarşı sepeti henüz bu sürücüden yönetilmiyor');

    case 'siparis-durum':
      return { durum: 'bilinmiyor', ozet: 'Getir sipariş durumu Getir uygulamasında' };

    default:
      throw new SurucuHatasi('gecersiz', 'bilinmeyen komut: ' + komut);
  }
}

const KILIT = path.join(HOME, '.atl/run/getir-surucu.lock');
async function kilitAl(azamiMs = 150_000) {
  fs.mkdirSync(path.dirname(KILIT), { recursive: true });
  const bitis = Date.now() + azamiMs;
  for (;;) {
    try {
      fs.writeFileSync(KILIT, String(process.pid), { flag: 'wx' });
      return () => { try { if (fs.readFileSync(KILIT, 'utf8') === String(process.pid)) fs.rmSync(KILIT); } catch {} };
    } catch {
      const pid = Number(fs.readFileSync(KILIT, 'utf8').trim() || 0);
      let canli = false;
      try { if (pid > 0) { process.kill(pid, 0); canli = true; } } catch {}
      if (!canli) { fs.rmSync(KILIT, { force: true }); continue; }
      if (Date.now() > bitis) throw new SurucuHatasi('mesgul', 'Getir sürücüsü başka bir işle meşgul');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function artiklariKapat() {
  const kayit = await import(path.join(TARAYICI, 'sahiplik.mjs'));
  const acik = new Set((await kayit.sekmeler().catch(() => [])).map((t) => t.id));
  for (const id of kayit.benimkiler('getir')) {
    if (acik.has(id)) await kayit.sekmeKapat(id);
    kayit.sahipSil(id, 'getir');
  }
}

async function ana() {
  let kilidiBirak = () => {};
  let baglanti;
  try {
    kilidiBirak = await kilitAl();
    await artiklariKapat();
    const { tarayiciyaBaglan } = await import(path.join(TARAYICI, 'baglan.mjs'));
    baglanti = await tarayiciyaBaglan({ oturum: 'getir', zamanAsimi: 60_000 });
  } catch (e) {
    kilidiBirak();
    yaz({ ok: false, komut, hata: e instanceof SurucuHatasi ? e.kod : 'tarayici', mesaj: String(e?.message || e).split('\n')[0].slice(0, 300) });
    return;
  }
  const { baglam, kapat } = baglanti;
  const acilanlar = [];
  const durdur = async () => {
    for (const s of acilanlar) await s.close().catch(() => {});
    await kapat().catch(() => {});
    kilidiBirak();
    process.exit(143);
  };
  process.once('SIGTERM', durdur);
  process.once('SIGINT', durdur);
  try {
    yaz({ ok: true, komut, ...(await calistir(baglam, acilanlar)) });
  } catch (e) {
    if (e instanceof SurucuHatasi) yaz({ ok: false, komut, hata: e.kod, mesaj: e.message, ...e.ek });
    else yaz({ ok: false, komut, hata: 'beklenmeyen', mesaj: String(e?.message || e).slice(0, 400) });
  } finally {
    for (const s of acilanlar) await s.close().catch(() => {});
    await kapat();
    kilidiBirak();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  ana();
}
