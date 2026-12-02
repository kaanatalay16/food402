// atalay/tgo-api.mjs - TGO Yemek (Trendyol Go) uçları, kalıcı tarayıcının içinden.
//
// Kaynak: food402 by rersozlu (https://github.com/rersozlu/food402), shared/api.ts, MIT lisansı.
// Copyright (c) rafiers. Uç adresleri, istek gövdeleri ve cevap eşlemeleri oradan alınıp JavaScript'e uyarlandı.
// Değişiklikler (Atalay Yazılım, 2026-11-30): istekler Node'dan değil, Kaan'ın girişli olduğu tgoyemek.com sekmesinin
// içinden `fetch` ile atılır (tarayıcı kendi User-Agent'ını ve Origin'ini yazar); kimlik bilgisi okunmaz ve saklanmaz,
// yalnız tarayıcıdaki `tgo-token` çerezi kullanılır; Google Places modülü ve adres ekleme alınmadı; yalnız
// api.tgoapis.com ve payment.tgoapps.com adreslerine istek gidebilir. Ödeme çağrısı (`odemeYap`) yalnız
// tgo-surucu.mjs'deki onay kapısının arkasından çağrılır.

export const API_BASE = 'https://api.tgoapis.com';
export const PAYMENT_API_BASE = 'https://payment.tgoapps.com';
const IZINLI = new Set(['api.tgoapis.com', 'payment.tgoapps.com']);

export class TgoHatasi extends Error {
  constructor(kod, mesaj, durum = null) { super(mesaj); this.kod = kod; this.durum = durum; }
}

/**
 * Tek istek: sekmenin içinde çalışır. `odeme` başlıkları food402'nin createPaymentHeaders'ıdır.
 * @returns {Promise<{status: number, veri: any, metin: string}>}
 */
export async function istek(sayfa, { url, method = 'GET', token = null, govde = undefined, odeme = false }) {
  const host = new URL(url).hostname;
  if (!IZINLI.has(host)) throw new TgoHatasi('izinsiz_adres', `izinli olmayan adres: ${host}`);

  return sayfa.evaluate(async ({ url, method, token, govde, odeme }) => {
    const uuid = () => crypto.randomUUID();
    const basliklar = odeme
      ? {
          accept: '*/*',
          'accept-language': 'tr-TR',
          Authorization: `bearer ${token}`,
          'Content-Type': 'application/json',
          'app-name': 'TrendyolGo',
          'x-applicationid': '1',
          'x-channelid': '4',
          'x-storefrontid': '1',
          'x-features': 'OPTIONAL_REBATE;MEAL_CART_ENABLED;MEAL_CARD_TRENDYOL_PROMOTION;PICKUP_FEE_ENABLED;VAS_QUANTITY_ENABLED;',
          'x-supported-payment-options': 'MULTINET;SODEXO;EDENRED;ON_DELIVERY;SETCARD',
          'x-session-id': '',
          'x-personalization-id': '',
        }
      : {
          Accept: 'application/json, text/plain, */*',
          'x-correlationid': uuid(),
          pid: uuid(),
          sid: uuid(),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(govde !== undefined ? { 'Content-Type': 'application/json' } : {}),
        };
    const r = await fetch(url, { method, headers: basliklar, body: govde !== undefined ? JSON.stringify(govde) : undefined, credentials: 'include' });
    const metin = await r.text();
    let veri = null;
    try { veri = JSON.parse(metin); } catch {}
    return { status: r.status, veri, metin: metin.slice(0, 1500) };
  }, { url, method, token, govde, odeme });
}

async function iste(sayfa, secenek, ne) {
  const c = await istek(sayfa, secenek);
  if (c.status === 401) throw new TgoHatasi('giris_gerekli', 'Trendyol Go oturumu kapalı', 401);
  if (c.status === 429) throw new TgoHatasi('hiz_siniri', 'Trendyol Go istek sınırı', 429);
  if (c.status < 200 || c.status >= 300) {
    const ayrinti = c.veri?.detail || c.veri?.errorDetails?.[0]?.errorMessage || c.metin.slice(0, 200);
    throw new TgoHatasi('istek', `${ne}: ${c.status} ${ayrinti}`, c.status);
  }
  return c.veri;
}

const sepetGrubu = (group) => ({
  store: {
    id: group?.store?.id ?? 0,
    name: group?.store?.name ?? '',
    averageDeliveryInterval: group?.store?.averageDeliveryInterval ?? '',
    minAmount: group?.store?.minAmount ?? 0,
  },
  products: (group?.products || []).map((p) => ({
    productId: p.productId,
    itemId: p.itemId,
    name: p.name,
    quantity: p.quantity,
    salePrice: p.salePrice,
    marketPrice: p.marketPrice ?? 0,
    description: p.description ?? '',
    modifierProducts: (p.modifierProducts || []).map((m) => ({ productId: m.productId, modifierGroupId: m.modifierGroupId, name: m.name, price: m.price })),
  })),
});

const sepetCevabi = (data) => ({
  storeGroups: (data?.groupedProducts || []).map(sepetGrubu),
  summary: (data?.summary || []).map((s) => ({ title: s.title, amount: s.amount, isPromotion: s.isPromotion ?? false })),
  totalProductCount: data?.totalProductCount ?? 0,
  totalPrice: data?.totalPrice ?? 0,
  deliveryPrice: data?.deliveryPrice ?? 0,
  warnings: (data?.warnings || []).map((w) => w.message || String(w)),
});

export async function adresler(sayfa, token) {
  const d = await iste(sayfa, { url: `${API_BASE}/web-user-apimemberaddress-santral/addresses`, token }, 'adresler');
  return (d?.addresses || d || []).map((a) => ({
    id: a.id, addressName: a.addressName, addressLine: a.addressLine, neighborhoodName: a.neighborhoodName,
    addressType: a.addressType ?? null, company: a.company ?? null,
    districtName: a.districtName, cityName: a.cityName, latitude: a.latitude, longitude: a.longitude,
  }));
}

export async function restoranAra(sayfa, token, sorgu, lat, lng) {
  const p = new URLSearchParams({ searchQuery: sorgu, latitude: String(lat), longitude: String(lng), pageSize: '20', page: '1' });
  const d = await iste(sayfa, { url: `${API_BASE}/web-restaurant-apirestaurant-santral/restaurants/in/search?${p}`, token }, 'arama');
  return (d?.restaurants || []).map((r) => ({
    id: r.id,
    name: r.name,
    kitchen: r.kitchen ?? '',
    rating: r.rating ?? 0,
    ratingText: r.ratingText ?? '',
    minBasketPrice: r.minBasketPrice ?? 0,
    averageDeliveryInterval: r.averageDeliveryInterval ?? '',
    neighborhoodName: r.location?.neighborhoodName ?? '',
    isClosed: r.isClosed ?? false,
    campaignText: r.campaignText ?? null,
    products: (r.products || []).slice(0, 5).map((u) => ({ id: u.id, name: u.name, price: u.price?.salePrice ?? u.price ?? 0 })),
  }));
}

export async function menu(sayfa, token, restoranId, lat, lng) {
  const p = new URLSearchParams({ latitude: String(lat), longitude: String(lng) });
  const d = await iste(sayfa, { url: `${API_BASE}/web-restaurant-apirestaurant-santral/restaurants/${Number(restoranId)}?${p}`, token }, 'menü');
  const r = d?.restaurant;
  return {
    info: {
      id: r?.info?.id,
      name: r?.info?.name,
      status: r?.info?.status,
      rating: r?.info?.score?.overall ?? 0,
      deliveryTime: r?.info?.deliveryInfo?.eta ?? '',
      minOrderPrice: r?.info?.deliveryInfo?.minPrice ?? 0,
      closed: r?.info?.closed ?? (r?.info?.status ? r.info.status !== 'OPEN' : false),
      tempClosed: r?.info?.tempClosed ?? false,
      workingHours: r?.info?.workingHours ?? '',
    },
    categories: (r?.sections || []).map((s) => ({
      name: s.name,
      items: (s.products || []).map((u) => ({ id: u.id, name: u.name, description: u.description ?? '', price: u.price?.salePrice ?? 0 })),
    })),
  };
}

export async function urunAyrintisi(sayfa, token, restoranId, urunId, lat, lng) {
  const p = new URLSearchParams({ latitude: String(lat), longitude: String(lng) });
  // Restoran kapalıyken (çalışma saati dışı ya da geçici kapalı) uç 404 "request is not successful for
  // get-product-detail external provider" döner (02.12.2026 ölçüldü: aynı restoran açıkken 200). Bu uç adresinin
  // değiştiği anlamına gelmez; kapalı restoran olarak bildirilir.
  let d;
  try {
    d = await iste(sayfa, {
      url: `${API_BASE}/web-restaurant-apirestaurant-santral/restaurants/${Number(restoranId)}/products/${Number(urunId)}?${p}`,
      method: 'POST', token, govde: {},
    }, 'ürün ayrıntısı');
  } catch (e) {
    if (e instanceof TgoHatasi && e.durum === 404 && /get-product-detail/.test(e.message)) {
      throw new TgoHatasi('restoran_kapali', 'Restoran şu an sipariş almıyor (kapalı); ürün ayrıntısı açılmadı', 404);
    }
    throw e;
  }
  return {
    productId: d?.productId,
    productName: d?.productName,
    price: d?.price?.salePrice ?? 0,
    components: (d?.components || []).map((c) => ({
      type: c.type,
      title: c.title,
      modifierGroupId: c.modifierGroupId,
      isSingleChoice: c.isSingleChoice ?? false,
      minSelections: c.min ?? 0,
      maxSelections: c.max ?? 0,
      options: (c.options || []).map((o) => ({
        id: o.optionId, name: o.title, price: o.price?.salePrice ?? 0, selected: o.selected ?? false,
        isPopular: o.badges?.some((b) => b.type === 'POPULAR_OPTION') ?? false,
      })),
    })),
  };
}

export async function teslimatAdresiSec(sayfa, token, adresId, faturaAdresId = null) {
  await iste(sayfa, {
    url: `${API_BASE}/web-checkout-apicheckout-santral/shipping`, method: 'POST', token,
    govde: { shippingAddressId: Number(adresId), invoiceAddressId: Number(faturaAdresId ?? adresId) },
  }, 'teslimat adresi');
}

export async function sepeteEkle(sayfa, token, { storeId, items, latitude, longitude }) {
  const d = await iste(sayfa, {
    url: `${API_BASE}/web-checkout-apicheckout-santral/carts/items`, method: 'POST', token,
    govde: { storeId: Number(storeId), items, isFlashSale: false, storePickup: false, latitude: Number(latitude), longitude: Number(longitude) },
  }, 'sepete ekle');
  return sepetCevabi(d);
}

/** Sipariş notu ve teslimat tercihleri (food402 updateCustomerNote). */
export async function siparisNotu(sayfa, token, { customerNote, noServiceWare, contactlessDelivery, dontRingBell }) {
  await iste(sayfa, {
    url: `${API_BASE}/web-checkout-apicheckout-santral/carts/customerNote`, method: 'PUT', token,
    govde: { customerNote: String(customerNote).slice(0, 250), noServiceWare: !!noServiceWare, contactlessDelivery: !!contactlessDelivery, dontRingBell: !!dontRingBell },
  }, 'sipariş notu');
}

export async function sepet(sayfa, token) {
  return sepetCevabi(await iste(sayfa, { url: `${API_BASE}/web-checkout-apicheckout-santral/carts`, token }, 'sepet'));
}

export async function sepetiBosalt(sayfa, token) {
  await iste(sayfa, { url: `${API_BASE}/web-checkout-apicheckout-santral/carts`, method: 'DELETE', token }, 'sepeti boşalt');
  // Ödeme sayfası açılmış sepette toplu silme bazen kalemi bırakıyor (30.11.2026): kalanlar tek tek silinir.
  for (let i = 0; i < 15; i++) {
    const kalan = (await sepet(sayfa, token)).storeGroups.flatMap((g) => g.products);
    if (!kalan.length) return;
    await iste(sayfa, { url: `${API_BASE}/web-checkout-apicheckout-santral/carts/items/${encodeURIComponent(kalan[0].itemId)}`, method: 'DELETE', token }, 'kalem sil');
  }
  throw new TgoHatasi('istek', 'sepet boşaltılamadı');
}

export async function odemeyeHazir(sayfa, token) {
  const c = await istek(sayfa, { url: `${API_BASE}/web-checkout-apicheckout-santral/carts?cartContext=payment&limitPromoMbs=false`, token });
  if (c.status === 400) return { ...sepetCevabi(null), bos: true };
  if (c.status === 401) throw new TgoHatasi('giris_gerekli', 'Trendyol Go oturumu kapalı', 401);
  if (c.status < 200 || c.status >= 300) throw new TgoHatasi('istek', `ödeme hazırlığı: ${c.status}`, c.status);
  return { ...sepetCevabi(c.veri), bos: (c.veri?.totalProductCount ?? 0) === 0 };
}

export async function kayitliKartlar(odemeSayfasi, token) {
  const d = await iste(odemeSayfasi, { url: `${PAYMENT_API_BASE}/v2/cards/`, token, odeme: true }, 'kayıtlı kartlar');
  return (d?.json?.cards || d?.cards || []).map((k) => ({
    cardId: k.cardId, name: k.name ?? '', maskedCardNumber: k.maskedCardNumber ?? '', bankName: k.bankName ?? '',
    cardNetwork: k.cardNetwork ?? '', isDebitCard: k.isDebitCard ?? false, cvvRequired: k.cvvRequired ?? false,
  }));
}

/**
 * Kayıtlı kartla öder (food402 placeOrder). Kart numarası hiçbir yerde girilmez: `savedCardId` ve maskeli
 * numaranın ilk altı hanesi gider. Bu fonksiyon yalnız onay kapısından sonra çağrılır.
 */
export async function odemeYap(odemeSayfasi, token, kart) {
  const binCode = String(kart.maskedCardNumber).substring(0, 6) + '**';
  await iste(odemeSayfasi, {
    url: `${PAYMENT_API_BASE}/v3/payment/options`, method: 'POST', token, odeme: true,
    govde: { paymentType: 'payWithCard', data: { savedCardId: kart.cardId, binCode, installmentId: 0, reward: null, installmentPostponingSelected: false } },
  }, 'ödeme yöntemi');
  const c = await istek(odemeSayfasi, {
    url: `${PAYMENT_API_BASE}/v2/payment/pay`, method: 'POST', token, odeme: true,
    govde: { customerSelectedThreeD: false, paymentOptions: [{ name: 'payWithCard', cardNo: '', customerSelectedThreeD: false }], callbackUrl: 'https://tgoyemek.com/odeme' },
  });
  const d = c.veri || {};
  if (d.json?.content || d.requires3DSecure || d.redirectUrl || d.threeDSecureUrl || d.htmlContent) {
    return { basarili: false, ucBoyut: true };
  }
  if (c.status < 200 || c.status >= 300) throw new TgoHatasi('odeme', `ödeme: ${c.status} ${c.metin.slice(0, 200)}`, c.status);
  return { basarili: true, siparisNo: d.orderId || d.orderNumber || d.id || null };
}

export async function siparisler(sayfa, token) {
  const d = await iste(sayfa, { url: `${API_BASE}/web-checkout-apicheckout-santral/orders?page=1&pageSize=10`, token }, 'siparişler');
  return (d?.orders || []).map((o) => ({
    id: o.id, orderDate: o.orderDate ?? '', store: o.store?.name ?? '',
    status: o.status?.status ?? '', statusText: o.status?.statusText ?? '', totalPrice: o.price?.totalPrice ?? 0,
  }));
}

/**
 * Restoranın faturası (sitedeki "Fatura Görüntüle" aynı ucu çağırır). Cevap PDF ise baytlar, JSON içinde adres varsa o
 * adresten PDF indirilir (yalnız https). Fatura yüklenmemişse { yok: true }.
 */
export async function faturaIndir(sayfa, token, siparisId) {
  const indir = (url, yetki) => sayfa.evaluate(async ({ url, yetki }) => {
    const r = await fetch(url, {
      headers: yetki ? { Authorization: `Bearer ${yetki}`, Accept: 'application/pdf, application/json, */*', 'x-correlationid': crypto.randomUUID(), pid: crypto.randomUUID(), sid: crypto.randomUUID() } : {},
      credentials: yetki ? 'include' : 'omit',
    });
    const tip = r.headers.get('content-type') || '';
    const b = new Uint8Array(await r.arrayBuffer());
    let ikili = '';
    for (let i = 0; i < b.length; i += 0x8000) ikili += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return { status: r.status, tip, b64: btoa(ikili) };
  }, { url, yetki });

  const c = await indir(`${API_BASE}/web-checkout-apicheckout-santral/download-invoice/${encodeURIComponent(String(siparisId))}`, token);
  const veri = Buffer.from(c.b64, 'base64');
  const pdfMi = (b) => b.length > 4 && b.subarray(0, 5).toString('latin1') === '%PDF-';
  if (c.status === 401) throw new TgoHatasi('giris_gerekli', 'Trendyol Go oturumu kapalı', 401);
  if (c.status === 404) return { yok: true };
  if (c.status < 200 || c.status >= 300) throw new TgoHatasi('istek', `fatura: ${c.status}`, c.status);
  if (pdfMi(veri)) return { pdf: veri, tip: c.tip };

  let json = null;
  try { json = JSON.parse(veri.toString('utf8')); } catch {}
  const adres = json && (json.url || json.invoiceUrl || json.downloadUrl || json.link || json.data?.url);
  if (typeof adres === 'string' && /^https:\/\//.test(adres)) {
    const d = await indir(adres, null);
    const b = Buffer.from(d.b64, 'base64');
    if (d.status === 200 && pdfMi(b)) return { pdf: b, tip: d.tip };
    return { tip: d.tip, ozet: `adres ${new URL(adres).hostname} PDF döndürmedi (${d.status})` };
  }
  return { tip: c.tip, ozet: veri.toString('utf8').slice(0, 200) };
}

export async function siparisAyrintisi(sayfa, token, siparisId) {
  const d = await iste(sayfa, { url: `${API_BASE}/web-checkout-apicheckout-santral/orders/detail?${new URLSearchParams({ orderId: String(siparisId) })}`, token }, 'sipariş ayrıntısı');
  const item = d?.shipment?.items?.[0];
  return {
    orderId: d?.summary?.orderId ?? siparisId,
    orderNumber: d?.summary?.orderNumber ?? '',
    eta: d?.shipment?.summary?.eta ?? '',
    deliveredDate: d?.shipment?.summary?.deliveredDate ?? '',
    status: item?.status?.status ?? '',
    statusText: item?.status?.statusText ?? '',
    totalPrice: d?.summary?.price?.totalPrice ?? 0,
  };
}
