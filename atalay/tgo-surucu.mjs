#!/usr/bin/env node
// atalay/tgo-surucu.mjs - atalay.one yemek sistemi için Trendyol Go sürücüsü (atalay.one docs/yemek.md).
//
// Uçlar food402'den (rersozlu, MIT) alındı, bkz. tgo-api.mjs ve THIRD_PARTY_NOTICES. İstekler kalıcı tarayıcıda
// Kaan'ın girişli olduğu tgoyemek.com sekmesinin içinden, insan hızında atılır; kimlik bilgisi hiçbir dosyaya yazılmaz.
// Çıktı stdout'a tek satır JSON: {"ok":true,...} ya da {"ok":false,"hata":"<kod>","mesaj":"..."}.
//
//   node tgo-surucu.mjs durum
//   node tgo-surucu.mjs ara --sorgu burger [--adres-adi Ev]
//   node tgo-surucu.mjs menu --restoran 456881 [--sorgu tavuk] [--adres-adi Ev]
//   node tgo-surucu.mjs sepet --restoran 456881 --kalemler '[{"ad":"...","adet":1,"secenekler":["Kola"]}]' [--adres-adi Ev] [--kart-son4 1234]
//   node tgo-surucu.mjs sepet-oku
//   node tgo-surucu.mjs bosalt
//   node tgo-surucu.mjs siparis-ver --siparis <id> --token <tek kullanımlık> [--kuru]
//   node tgo-surucu.mjs siparis-durum [--siparis-no <id>]
//   node tgo-surucu.mjs fis-talep --siparis-no <id> --aciklama '<en çok 150 karakter>' [--kuru]
//   node tgo-surucu.mjs fis-talepleri
//
// Sipariş yalnız Kaan'ın Atalay One'daki "Onayla" dokunuşuyla verilir: `siparis-ver`, atalay.one'ın o dokunuşla
// yazdığı tek kullanımlık onay dosyasını (YEMEK_ONAY_DIZIN/<id>.json: token, toplam, kart, son geçerlilik) okur ve
// siler; ödeme sayfasındaki toplam onaylanandan farklıysa ödeme yapmaz, yeni tutarı döner.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tgo from './tgo-api.mjs';
import * as asistan from './tgo-asistan.mjs';

const HOME = os.homedir();
const TARAYICI = process.env.YEMEK_TARAYICI_DIZIN || path.join(HOME, 'projects/atl/services/tarayici');
const ONAY_DIZIN = process.env.YEMEK_ONAY_DIZIN || path.join(HOME, 'projects/atalay.one/laravel/storage/app/yemek/onay');
// Girişsiz aramada kullanılan konum (Ataşehir Bulvarı). Girişliyken kayıtlı adresin konumu kullanılır.
const VARSAYILAN_KONUM = (process.env.YEMEK_VARSAYILAN_KONUM || '40.99251,29.12698').split(',').map(Number);
const VARSAYILAN_NOT = 'LÜTFEN FİŞİ / SLİPİ POŞETE MUTLAKA KOYUN, fatura için gerekiyor. Teşekkürler.';
const ODEME_SAYFASI = 'https://payment.tgoapps.com/v3/tgo/card-fragment?application-id=1&storefront-id=1&culture=tr-TR';

const komut = process.argv[2] || '';
const arg = (k, d = null) => {
  const i = process.argv.indexOf('--' + k);
  return i > 0 && process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d;
};
const bayrak = (k) => process.argv.includes('--' + k);
const yaz = (v) => process.stdout.write(JSON.stringify(v) + '\n');
const bekle = (min = 700, max = 1800) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

class SurucuHatasi extends Error {
  constructor(kod, mesaj, ek = {}) { super(mesaj); this.kod = kod; this.ek = ek; }
}

export const normal = (s) => String(s ?? '')
  .toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i')
  .replace(/[^a-z0-9]+/g, ' ').trim();

// tgo-token çerezi (httpOnly): tarayıcı bağlamından okunur, süresi JWT'den.
async function jeton(baglam) {
  const cerez = (await baglam.cookies('https://tgoyemek.com')).find((c) => c.name === 'tgo-token');
  if (!cerez?.value) return null;
  try {
    const yuk = JSON.parse(Buffer.from(cerez.value.split('.')[1], 'base64url').toString('utf8'));
    if (yuk.exp && yuk.exp * 1000 < Date.now() + 60_000) return null;
  } catch { /* JWT değilse çerezin kendisi geçerli sayılır, 401 gelirse giriş istenir */ }
  return cerez.value;
}

// Sayfa yalnız istekleri tgoyemek.com kökeninden atmak için açılır; tam yüklenmesi beklenmez. Makine yükü 60-100'e
// çıkınca `domcontentloaded` 45 sn'de gelmiyordu (30.11.2026): yanıtın gelmesi (`commit`) yeter, iki kez denenir.
async function git(sayfa, url, ne) {
  let son;
  for (let deneme = 1; deneme <= 2; deneme++) {
    try {
      await sayfa.goto(url, { waitUntil: 'commit', timeout: 60_000 });
      await sayfa.waitForLoadState('domcontentloaded', { timeout: 20_000 }).catch(() => {});
      return;
    } catch (e) {
      son = e;
      await bekle(2000, 4000);
    }
  }
  throw new SurucuHatasi('zaman_asimi', `${ne} açılamadı (makine yoğun olabilir): ${String(son?.message || son).split('\n')[0].slice(0, 160)}`);
}

async function tgoSekmesi(baglam) {
  const sayfa = await baglam.newPage();
  await git(sayfa, 'https://tgoyemek.com/', 'Trendyol Go sayfası');
  await bekle(1200, 2200);
  return sayfa;
}

async function asistanSekmesi(baglam) {
  const sayfa = await baglam.newPage();
  await git(sayfa, asistan.ASISTAN_SAYFA, 'Trendyol Go asistanı');
  await bekle(1200, 2200);
  return sayfa;
}

// Oturum ölçümü girişli bir uca bakar (02.12.2026, Kaan: "düştü deyip duruyor, aslında düşmemiş"). Çerezin varlığı
// yetmez: sunucu jetonu reddetmişse adres listesi 401 döner, giriş düşmüştür. Yalnız 401 (`giris_gerekli`) girişsiz
// sayılır; zaman aşımı ve diğer hatalar fırlatılır, atalay.one onları "ölçülemedi" diye ayrı tutar.
export async function oturumOlc(t, adresleriGetir) {
  if (!t) return { girisli: false, adresler: null };
  try {
    return { girisli: true, adresler: await adresleriGetir() };
  } catch (e) {
    if (e?.kod === 'giris_gerekli') return { girisli: false, adresler: null };
    throw e;
  }
}

function girisGerekli(t) {
  if (!t) throw new SurucuHatasi('giris_gerekli', 'Trendyol Go oturumu kapalı: kalıcı tarayıcıda tgoyemek.com girişi gerekli');
  return t;
}

async function adresSec(sayfa, t, hazirListe = null) {
  const liste = hazirListe ?? await tgo.adresler(sayfa, t);
  if (!liste.length) throw new SurucuHatasi('adres_yok', 'Trendyol Go hesabında kayıtlı adres yok');
  // Sıra: açık seçim (--adres-adi), sitenin başlıkta seçili gösterdiği adres ("Ev (Küçükbakkalköy Mah)"), adı "Ev"
  // olan. API listesi seçili adresi başa koymuyor (30.11.2026: ilk sırada başka şehirdeki adres vardı); hiçbiri
  // tutmazsa sepet kurulmaz, yanlış adrese sipariş riski alınmaz.
  const ad = arg('adres-adi');
  const sitedeki = await sayfa.evaluate(() => {
    const m = (document.querySelector('header')?.innerText || '').match(/^(.+?) \(([^)]+)\)\s*$/m);
    return m ? { ad: m[1].trim(), semt: m[2].trim() } : null;
  }).catch(() => null);
  const adres = (ad && liste.find((a) => normal(a.addressName) === normal(ad)))
    || (sitedeki && liste.find((a) => normal(a.addressName) === normal(sitedeki.ad) && normal(a.neighborhoodName) === normal(sitedeki.semt)))
    || liste.find((a) => normal(a.addressName) === 'ev');
  if (!adres) {
    throw new SurucuHatasi('adres_secilmedi', 'Teslimat adresi belirlenemedi; yemek tercihlerine adres adı yaz', { adresler: liste.map((a) => a.addressName) });
  }
  return { ...adres, ozet: [adres.addressName, adres.neighborhoodName, adres.districtName].filter(Boolean).join(' · ') };
}

// Ürün ayrıntısından sepete gidecek seçimleri kurar. İstenen seçenek adıyla eşleşir; seçimi yapılmamış zorunlu
// grupta önceden seçili, yoksa ücretsiz, yoksa popüler ilk seçenek alınır ve `otomatik` diye bildirilir.
const OLUMSUZ = /istemiyorum|istemem|olmasin|olmadan|gerek yok|hayir/; // normal() sonrası (ASCII, küçük harf)

// İçecek kuralı atalay.one'dan gelir (config/yemek.php → icecek; Kaan, 02.12.2026: "ayranı ben çok sevmiyorum"):
// zorunlu grupta "istemiyorum" yoksa `tercih` sırasıyla su / maden suyu seçilir, `yasak`taki içecek kendiliğinden hiç
// seçilmez. Eşleşme tam sözcükle, normal() sonrası.
const sozcukVar = (ad, kelime) => (' ' + normal(ad).replace(/[^a-z0-9]+/g, ' ').trim() + ' ').includes(' ' + kelime + ' ');

export function secimleriKur(ayrinti, istenenler = [], icecek = { yasak: [], tercih: [] }) {
  const istenen = istenenler.map(normal);
  const yasak = (icecek.yasak || []).map(String);
  const tercih = (icecek.tercih || []).map(String);
  const yasakMi = (o) => !OLUMSUZ.test(normal(o.name)) && yasak.some((k) => sozcukVar(o.name, k));
  const modifierProducts = [];
  const secimler = [];
  for (const g of ayrinti.components || []) {
    if (!g.modifierGroupId || !(g.options || []).length) continue;
    const eslesen = g.options.filter((o) => istenen.includes(normal(o.name)));
    let secilen = eslesen.slice(0, Math.max(1, g.maxSelections || 1));
    let otomatik = false;
    if (!secilen.length && (g.minSelections || 0) > 0) {
      // Diyet (Kaan, 30.11.2026): ekmek, sos, promosyon gibi eklentide varsayılan "istemiyorum"dur. Sonra önceden
      // seçili, sonra ücretsiz, sonra popüler seçenek.
      const uygun = g.options.filter((o) => !yasakMi(o));
      const tercihEdilen = tercih.map((t) => uygun.find((o) => sozcukVar(o.name, t))).find(Boolean);
      const aday = g.options.find((o) => OLUMSUZ.test(normal(o.name))) || tercihEdilen || uygun.find((o) => o.selected)
        || uygun.find((o) => !o.price) || uygun.find((o) => o.isPopular);
      if (!aday) {
        throw new SurucuHatasi('secenek_gerekli', `"${ayrinti.productName}" için "${g.title}" seçimi gerekli`, {
          bolum: g.title, secenekler: g.options.slice(0, 12).map((o) => `${o.name} (${o.price} TL)`),
        });
      }
      secilen = [aday];
      otomatik = true;
    }
    for (const o of secilen) {
      modifierProducts.push({ productId: o.id, modifierGroupId: g.modifierGroupId, modifierProducts: [], ingredientOptions: { excludes: [], includes: [] } });
      secimler.push({ bolum: g.title, ad: o.name, fiyat: o.price, otomatik });
    }
  }
  return { modifierProducts, secimler };
}

/** Restoran sipariş almıyorsa (kapalı ya da geçici kapalı) çalışma saatiyle `restoran_kapali` fırlatır. */
export function restoranAcikOlmali(info) {
  if (!info?.closed && !info?.tempClosed && (!info?.status || info.status === 'OPEN')) return;
  const saat = info?.workingHours ? ` (çalışma saatleri ${info.workingHours})` : '';
  const ne = info?.tempClosed ? 'geçici olarak kapalı' : 'şu an kapalı';
  throw new SurucuHatasi('restoran_kapali', `"${info?.name ?? 'Restoran'}" ${ne}${saat}; sepet kurulmadı`, {
    restoran: info?.name ?? null, calisma_saatleri: info?.workingHours || null,
  });
}

export function urunBul(menu, ad) {
  const hedef = normal(ad);
  const hepsi = menu.categories.flatMap((k) => k.items.map((u) => ({ ...u, kategori: k.name })));
  const bulunan = hepsi.find((u) => normal(u.name) === hedef) || hepsi.find((u) => normal(u.name).includes(hedef));
  if (!bulunan) {
    throw new SurucuHatasi('urun_yok', `"${ad}" menüde bulunamadı`, {
      benzer: hepsi.filter((u) => hedef.split(' ').some((p) => p.length > 2 && normal(u.name).includes(p))).slice(0, 8).map((u) => u.name),
    });
  }
  return bulunan;
}

function sepetOzeti(s) {
  const grup = s.storeGroups[0];
  return {
    restoran: grup ? { id: grup.store.id, ad: grup.store.name, min_sepet: grup.store.minAmount, sure: grup.store.averageDeliveryInterval } : null,
    kalemler: (grup?.products || []).map((p) => ({
      ad: p.name, adet: p.quantity, tutar: p.salePrice, secimler: p.modifierProducts.map((m) => m.name),
    })),
    satirlar: s.summary.map((x) => ({ ad: x.title, tutar: x.amount, indirim: x.isPromotion })),
    teslimat: s.deliveryPrice,
    toplam: s.totalPrice,
    uyarilar: s.warnings,
  };
}

async function odemeSekmesi(baglam) {
  const s = await baglam.newPage();
  await git(s, ODEME_SAYFASI, 'Trendyol Go ödeme sayfası');
  await bekle(1000, 1800);
  return s;
}

function kartSec(kartlar) {
  if (!kartlar.length) throw new SurucuHatasi('kart_yok', 'Trendyol Go hesabında kayıtlı kart yok');
  const son4 = arg('kart-son4');
  const kart = (son4 && kartlar.find((k) => String(k.maskedCardNumber).replace(/\D/g, '').endsWith(son4))) || kartlar[0];
  return { id: kart.cardId, maske: kart.maskedCardNumber, banka: kart.bankName, ag: kart.cardNetwork, cvv: kart.cvvRequired };
}

function onayDosyasiniTuket(siparis, token) {
  if (!/^\d{1,12}$/.test(String(siparis)) || !/^[a-f0-9]{48,128}$/.test(String(token))) {
    throw new SurucuHatasi('onay_yok', 'geçerli onay kimliği verilmedi');
  }
  const dosya = path.join(ONAY_DIZIN, `${siparis}.json`);
  let veri;
  try { veri = JSON.parse(fs.readFileSync(dosya, 'utf8')); } catch { throw new SurucuHatasi('onay_yok', 'bu sipariş için Kaan onayı yok'); }
  fs.rmSync(dosya, { force: true });
  if (veri.token !== token) throw new SurucuHatasi('onay_yok', 'onay kimliği tutmuyor');
  if (Date.parse(veri.gecerlilik) < Date.now()) throw new SurucuHatasi('onay_eskidi', 'onayın süresi doldu');
  if (typeof veri.toplam !== 'number' || veri.toplam <= 0) throw new SurucuHatasi('onay_yok', 'onayda tutar yok');
  return veri;
}

async function calistir(baglam, acilanlar) {
  const ac = async (f) => { const s = await f(baglam); acilanlar.push(s); return s; };
  const sayfa = await ac(tgoSekmesi);
  const t = await jeton(baglam);

  switch (komut) {
    case 'durum': {
      const o = await oturumOlc(t, () => tgo.adresler(sayfa, t));
      if (!o.girisli) return { girisli: false, adres: null, olcum: t ? 'adresler_401' : 'cerez_yok' };
      const adres = await adresSec(sayfa, t, o.adresler).catch(() => null);
      return { girisli: true, adres: adres?.ozet ?? null, olcum: 'adresler_200' };
    }

    case 'ara': {
      const sorgu = String(arg('sorgu', '')).trim().slice(0, 80);
      if (!sorgu) throw new SurucuHatasi('gecersiz', '--sorgu gerekli');
      const adres = t ? await adresSec(sayfa, t) : null;
      const [lat, lng] = adres ? [adres.latitude, adres.longitude] : VARSAYILAN_KONUM;
      const restoranlar = (await tgo.restoranAra(sayfa, t, sorgu, lat, lng)).map((r) => ({
        id: r.id, ad: r.name, mutfak: r.kitchen, puan: r.rating ? `${r.rating} ${r.ratingText}`.trim() : null,
        sure: r.averageDeliveryInterval, min_sepet: r.minBasketPrice, semt: r.neighborhoodName, kapali: r.isClosed,
        firsat: r.campaignText, urunler: r.products,
      }));
      return { sorgu, girisli: !!t, adres: adres?.ozet ?? null, restoranlar };
    }

    case 'menu': {
      const id = Number(arg('restoran'));
      if (!Number.isInteger(id) || id <= 0) throw new SurucuHatasi('gecersiz', '--restoran sayısal kimlik olmalı');
      const adres = t ? await adresSec(sayfa, t) : null;
      const [lat, lng] = adres ? [adres.latitude, adres.longitude] : VARSAYILAN_KONUM;
      const m = await tgo.menu(sayfa, t, id, lat, lng);
      const sorgu = normal(arg('sorgu', ''));
      const urunler = m.categories.flatMap((k) => k.items.map((u) => ({ kategori: k.name, ad: u.name, aciklama: u.description, fiyat: u.price, id: u.id })))
        .filter((u) => !sorgu || normal(`${u.ad} ${u.kategori} ${u.aciklama}`).includes(sorgu));
      return {
        restoran: { id: m.info.id, ad: m.info.name, durum: m.info.status, kapali: !!(m.info.closed || m.info.tempClosed), calisma_saatleri: m.info.workingHours || null, teslim: m.info.deliveryTime, min_sepet: m.info.minOrderPrice },
        urunler: urunler.slice(0, 80),
      };
    }

    case 'sepet': {
      girisGerekli(t);
      const id = Number(arg('restoran'));
      if (!Number.isInteger(id) || id <= 0) throw new SurucuHatasi('gecersiz', '--restoran sayısal kimlik olmalı');
      let kalemler;
      try { kalemler = JSON.parse(arg('kalemler', '[]')); } catch { throw new SurucuHatasi('gecersiz', '--kalemler JSON değil'); }
      let icecekKurali = { yasak: [], tercih: [] };
      try { icecekKurali = { ...icecekKurali, ...JSON.parse(arg('icecek', '{}')) }; } catch { throw new SurucuHatasi('gecersiz', '--icecek JSON değil'); }
      if (!Array.isArray(kalemler) || !kalemler.length || kalemler.length > 15) throw new SurucuHatasi('gecersiz', '1-15 kalem gerekli');

      const adres = await adresSec(sayfa, t);
      // Kapalı restoranda ürün ayrıntısı 404 döner (02.12.2026, #10-#12). Menü önce okunur, kapalıysa var olan sepete
      // ve adrese dokunulmadan, çalışma saatiyle durulur.
      const m = await tgo.menu(sayfa, t, id, adres.latitude, adres.longitude);
      restoranAcikOlmali(m.info);
      // Fatura şirkete kesilsin: hesapta kurumsal adres (vergi numaralı) varsa fatura adresi odur, yoksa teslimat adresi.
      const faturaAdresi = (await tgo.adresler(sayfa, t)).find((a) => a.addressType === 'CORPORATE') || null;
      await tgo.teslimatAdresiSec(sayfa, t, adres.id, faturaAdresi?.id ?? null);
      await bekle();
      await tgo.sepetiBosalt(sayfa, t).catch(() => {});
      await bekle();
      const items = [];
      const eklenenler = [];
      for (const k of kalemler) {
        const urun = urunBul(m, String(k.ad || ''));
        await bekle();
        const ayrinti = await tgo.urunAyrintisi(sayfa, t, id, urun.id, adres.latitude, adres.longitude);
        const { modifierProducts, secimler } = secimleriKur(ayrinti, Array.isArray(k.secenekler) ? k.secenekler.map(String) : [], icecekKurali);
        const adet = Math.min(10, Math.max(1, Number(k.adet) || 1));
        items.push({ productId: urun.id, quantity: adet, modifierProducts, ingredientOptions: { excludes: [], includes: [] } });
        eklenenler.push({ istenen: k.ad, eklenen: urun.name, adet, secimler });
      }
      await bekle();
      await tgo.sepeteEkle(sayfa, t, { storeId: id, items, latitude: adres.latitude, longitude: adres.longitude });
      await bekle();
      // Kaan faturayı poşetteki fiş/slipten işler (30.11.2026): her siparişin notu bunu vurgular.
      const not = String(arg('not', VARSAYILAN_NOT)).slice(0, 250);
      const tercih = { noServiceWare: !bayrak('servis-iste'), contactlessDelivery: !bayrak('temasli'), dontRingBell: !bayrak('zile-bas') };
      await tgo.siparisNotu(sayfa, t, { customerNote: not, ...tercih });
      await bekle();
      const hazir = await tgo.odemeyeHazir(sayfa, t);
      const odeme = await ac(odemeSekmesi);
      const kart = kartSec(await tgo.kayitliKartlar(odeme, t));
      return {
        restoran: { id, ad: m.info.name, teslim: m.info.deliveryTime, min_sepet: m.info.minOrderPrice },
        adres: adres.ozet, adres_id: adres.id, fatura: faturaAdresi ? (faturaAdresi.company || faturaAdresi.addressName) : null,
        girisli: true, eklenenler, kart, not, tercih, sepet: sepetOzeti(hazir),
      };
    }

    case 'sepet-oku': {
      girisGerekli(t);
      return { sepet: sepetOzeti(await tgo.sepet(sayfa, t)) };
    }

    case 'bosalt': {
      girisGerekli(t);
      await tgo.sepetiBosalt(sayfa, t);
      return { sepet: sepetOzeti(await tgo.sepet(sayfa, t)) };
    }

    case 'siparis-ver': {
      const onay = onayDosyasiniTuket(arg('siparis'), arg('token'));
      girisGerekli(t);
      const hazir = await tgo.odemeyeHazir(sayfa, t);
      if (hazir.bos) throw new SurucuHatasi('sepet_bos', 'sepet boş; yeniden hazırlanmalı');
      const toplam = Number(hazir.totalPrice);
      if (Math.abs(toplam - onay.toplam) > 0.009) {
        return { durum: 'tutar_degisti', toplam, onaylanan: onay.toplam, sepet: sepetOzeti(hazir) };
      }
      const odeme = await ac(odemeSekmesi);
      const kartlar = await tgo.kayitliKartlar(odeme, t);
      const kart = kartlar.find((k) => k.cardId === onay.kart_id);
      if (!kart) throw new SurucuHatasi('kart_yok', 'onaylanan kart hesapta yok');
      // Site notu "Siparişi Onayla"da, ödemeden hemen önce gönderiyor (ödeme sayfası notu sunucudan geri okumuyor).
      // Aynısı: fiş/slip notu ve teslimat tercihleri ödemeden önce bir kez daha yazılır.
      const not = String(onay.not || VARSAYILAN_NOT).slice(0, 250);
      await tgo.siparisNotu(sayfa, t, { customerNote: not, noServiceWare: true, contactlessDelivery: true, dontRingBell: true });
      if (bayrak('kuru')) return { durum: 'kuru', toplam, kart: kart.maskedCardNumber, not };
      await bekle(900, 1600);
      const sonuc = await tgo.odemeYap(odeme, t, kart);
      if (sonuc.ucBoyut) return { durum: '3d_gerekli', toplam };
      // Ödeme cevabı sipariş numarası döndürmüyor (30.11.2026, ilk gerçek sipariş): geçmişteki en yeni, aynı tutarlı sipariş.
      let no = sonuc.siparisNo ? String(sonuc.siparisNo) : null;
      if (!no) {
        await bekle(2500, 4000);
        const son = (await tgo.siparisler(sayfa, t).catch(() => []))[0];
        if (son && Math.abs(Number(son.totalPrice) - toplam) < 0.01) no = String(son.id);
      }
      return { durum: 'verildi', siparis_no: no, toplam, kart: kart.maskedCardNumber };
    }

    case 'fatura': {
      // Restoranın kestiği e-Arşiv fatura (sitedeki "Fatura Görüntüle"). Restoran yüklemediyse uç 404
      // `customer.invoice.not.found` döner; bu hata değil, "henüz yok"tur.
      girisGerekli(t);
      const no = String(arg('siparis-no', ''));
      if (!/^\d{6,20}$/.test(no)) throw new SurucuHatasi('gecersiz', '--siparis-no sayısal olmalı');
      const dizin = process.env.YEMEK_FATURA_DIZIN;
      if (!dizin) throw new SurucuHatasi('gecersiz', 'YEMEK_FATURA_DIZIN verilmedi');
      const c = await tgo.faturaIndir(sayfa, t, no);
      if (c.yok) return { durum: 'yok' };
      if (!c.pdf) return { durum: 'bilinmeyen', tip: c.tip, ozet: c.ozet };
      fs.mkdirSync(dizin, { recursive: true, mode: 0o700 });
      const yol = path.join(dizin, `tgo-${no}.pdf`);
      fs.writeFileSync(yol, c.pdf, { mode: 0o600 });
      return { durum: 'indirildi', yol, boy: c.pdf.length };
    }

    case 'siparis-durum': {
      girisGerekli(t);
      const no = arg('siparis-no');
      if (no) {
        const d = await tgo.siparisAyrintisi(sayfa, t, no);
        const teslim = !!d.deliveredDate || /DELIVERED/i.test(d.status);
        return { durum: teslim ? 'teslim' : /CANCEL/i.test(d.status) ? 'iptal' : 'yolda', ozet: [d.statusText, d.eta].filter(Boolean).join(' · ') };
      }
      const liste = await tgo.siparisler(sayfa, t);
      return { durum: liste[0] ? 'liste' : 'bilinmiyor', ozet: liste[0] ? `${liste[0].store} · ${liste[0].statusText}` : null, siparisler: liste };
    }

    case 'fis-talep': {
      // Sitedeki Asistan → Teslim Edilen Sipariş İşlemleri → "Fiş gelmedi." talebi (tgo-asistan.mjs). Aynı teslimata
      // talep varsa yenisi açılmaz. İstekler assistant.tgoapps.com sekmesinden (CORS yalnız oraya açık).
      girisGerekli(t);
      const no = String(arg('siparis-no', ''));
      if (!/^\d{6,20}$/.test(no)) throw new SurucuHatasi('gecersiz', '--siparis-no sayısal olmalı');
      const as = await ac(asistanSekmesi);
      try {
        return await asistan.fisTalebiAc(as, t, { siparisNo: no, aciklama: arg('aciklama', ''), kuru: bayrak('kuru'), bekle: () => bekle(900, 2000) });
      } catch (e) {
        if (e instanceof asistan.AsistanHatasi) throw new SurucuHatasi(e.kod, e.message);
        throw e;
      }
    }

    case 'fis-talepleri': {
      girisGerekli(t);
      const as = await ac(asistanSekmesi);
      return { talepler: await asistan.talepler(as, t, () => bekle(900, 2000)) };
    }

    default:
      throw new SurucuHatasi('gecersiz', 'bilinmeyen komut: ' + komut);
  }
}

// Aynı anda tek sürücü: MCP'den arama ile kuyruktaki sepet işi aynı `yemek` oturumunu paylaşır. Kilit sahibinin
// süreci ölmüşse kilit bayattır ve alınır.
const KILIT = path.join(HOME, '.atl/run/yemek-surucu.lock');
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
      if (Date.now() > bitis) throw new SurucuHatasi('mesgul', 'Trendyol Go sürücüsü başka bir işle meşgul');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// Önceki koşudan kalan `yemek` sekmeleri (süreç öldürülünce kapanmayanlar) kapatılır. Asılı kalan sekme Playwright'ın
// bağlantısını kilitliyordu: 30.11.2026'da Horizon yeniden başlayınca kalan sekme yüzünden sonraki her komut
// `connectOverCDP Timeout 30000ms` ile düştü. Kilit alınmışken çağrılır; o an başka yemek koşusu yoktur.
async function artiklariKapat() {
  const kayit = await import(path.join(TARAYICI, 'sahiplik.mjs'));
  const acik = new Set((await kayit.sekmeler().catch(() => [])).map((t) => t.id));
  let kapanan = 0;
  for (const id of kayit.benimkiler('yemek')) {
    if (acik.has(id) && await kayit.sekmeKapat(id)) kapanan++;
    kayit.sahipSil(id, 'yemek');
  }
  return kapanan;
}

async function ana() {
  let kilidiBirak = () => {};
  let baglanti;
  try {
    kilidiBirak = await kilitAl();
    await artiklariKapat();
    const { tarayiciyaBaglan } = await import(path.join(TARAYICI, 'baglan.mjs'));
    for (let deneme = 1; !baglanti; deneme++) {
      try {
        baglanti = await tarayiciyaBaglan({ oturum: 'yemek', zamanAsimi: 60_000 });
      } catch (e) {
        if (deneme >= 2) throw new SurucuHatasi('tarayici', 'Kalıcı tarayıcıya bağlanılamadı: ' + String(e?.message || e).split('\n')[0].slice(0, 200));
        await artiklariKapat();
        await bekle(3000, 5000);
      }
    }
  } catch (e) {
    kilidiBirak();
    if (e instanceof SurucuHatasi) yaz({ ok: false, komut, hata: e.kod, mesaj: e.message });
    else yaz({ ok: false, komut, hata: 'tarayici', mesaj: String(e?.message || e).split('\n')[0].slice(0, 300) });
    return;
  }
  const { baglam, kapat } = baglanti;
  const acilanlar = [];
  // Süreç durdurulursa (Horizon yeniden başlarken SIGTERM) sekmeler kapatılır, kilit bırakılır.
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
    else if (e instanceof tgo.TgoHatasi) yaz({ ok: false, komut, hata: e.kod, mesaj: e.message });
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
