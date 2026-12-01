// atalay/tgo-asistan.mjs - Trendyol Go "Asistan'a Bağlan" destek akışı (atalay.one docs/yemek-fis-talebi.md).
//
// Sitedeki akışın birebir aynısı: Teslim Edilen Sipariş İşlemleri → "Fiş gelmedi." → teslimat seçimi → açıklama →
// "Fiş Talebimi Oluştur". Uçlar assistant-meal-service'tir; CORS yalnız assistant.tgoapps.com kaynağına açıktır, bu
// yüzden istekler o adresin sekmesinin içinden atılır. Yetki tgoyemek.com'daki `tgo-token` JWT'sidir (sitedeki
// asistan iframe'i de aynı jetonu çıplak `authorization` başlığıyla yollar). Talep numarası yoktur: talep teslimat
// numarasıyla izlenir ("Talep Durumu Sorgulama" listesi).
const ASISTAN_API = 'https://api.tgoapis.com/assistant-meal-service/api';
export const ASISTAN_SAYFA = 'https://assistant.tgoapps.com/?platform=Web&appName=tgoApp&Page=WebChatBot&eventName=GET_MEAL_INITIAL&Channel=Meal&orderChannelId=4&themeId=2&parentOrigin=https%3A%2F%2Ftgoyemek.com&inApp=true';
const KANAL = '974feb0a-aaeb-11ea-bb37-0242ac130002';
// Sitedeki "Teslim Edilen Sipariş İşlemleri" düğmesinin bileşen kimliği (01.12.2026'da ölçüldü).
const TESLIM_EDILEN_BILESEN = 471;
export const ACIKLAMA_AZAMI = 150;

export class AsistanHatasi extends Error {
  constructor(kod, mesaj) { super(mesaj); this.kod = kod; }
}

async function cagir(sayfa, token, oturum, yol, govde) {
  const c = await sayfa.evaluate(async ({ url, token, oturum, govde, kanal }) => {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/plain, */*',
        'content-type': 'application/json',
        authorization: token,
        'assistant-language': 'tr',
        'accept-language': 'tr',
        appname: 'tgoApp',
        platform: 'Web',
        channelid: kanal,
        orderchannelid: '4',
        storefrontid: '1',
        eventname: 'GET_MEAL_INITIAL',
        statemachineid: oturum.durumMakinesi || 'null',
        segmentid: oturum.segment || '',
        'x-correlation-id': oturum.durumMakinesi || crypto.randomUUID(),
        // Sitedeki iframe bunları boş da olsa yollar; eksikte uç 400 MissingRequestHeader döner.
        buildname: 'null',
        'x-req-v': 'null',
        lcmember: '',
        subchannel: '',
        countrycode: '',
        sid: '',
        pid: '',
        assistantid: '',
        usersegment: 'undefined',
      },
      body: JSON.stringify(govde),
    });
    const metin = await r.text();
    let veri = null;
    try { veri = JSON.parse(metin); } catch {}
    return { status: r.status, veri, metin: metin.slice(0, 400) };
  }, { url: `${ASISTAN_API}/${yol}`, token, oturum, govde, kanal: KANAL });
  if (c.status === 401 || c.status === 403) throw new AsistanHatasi('giris_gerekli', 'Trendyol Go asistanı oturumu kabul etmedi');
  if (c.status === 429) throw new AsistanHatasi('hiz_siniri', 'Trendyol Go asistanı istek sınırı');
  if (c.status < 200 || c.status >= 300 || !c.veri) throw new AsistanHatasi('istek', `asistan ${yol}: ${c.status} ${c.metin.slice(0, 160)}`);
  return c.veri;
}

const bilesen = (cevap, tur) => (cevap?.components || []).find((k) => k.componentType === tur)?.componentData ?? null;
const metinler = (cevap) => (cevap?.components || [])
  .map((k) => k.componentData?.message || k.componentData?.label || k.componentData?.title)
  .filter((m) => typeof m === 'string' && m.trim() !== '');

async function baslat(sayfa, token, bekle) {
  const oturum = { durumMakinesi: null, segment: '' };
  const c = await cagir(sayfa, token, oturum, 'start', { data: null });
  if (!c.stateMachineId) throw new AsistanHatasi('beklenmeyen', 'asistan oturumu açılmadı');
  oturum.durumMakinesi = c.stateMachineId;
  oturum.segment = c.segmentId || '';
  await bekle();
  return oturum;
}

/** "Talep Durumu Sorgulama": son talepler (teslimat no, durum, tarih, tahmini süre). */
export async function talepler(sayfa, token, bekle, oturum = null) {
  oturum ??= await baslat(sayfa, token, bekle);
  const c = await cagir(sayfa, token, oturum, 'execute', { event: 'GET_MEAL_TICKET_LISTING', isMainTopic: true, hiddenEvent: null, componentsId: null, genericStateEvent: null, data: {} });
  const liste = bilesen(c, 'Tickets')?.items || [];
  return liste.map((t) => ({
    teslimat_no: String(t.shipmentNumber ?? ''),
    tarih: t.createDate ?? null,
    durum: t.status ?? null,
    sure: t.estimatedSla ?? null,
    ek: t.additionalInfo ?? null,
  }));
}

/**
 * Bir sipariş için "Fiş gelmedi." talebi açar. `kuru` ise talep oluşturma adımından önce durur.
 * Aynı teslimata açık talep zaten varsa yenisini açmaz.
 */
export async function fisTalebiAc(sayfa, token, { siparisNo, aciklama, kuru = false, bekle }) {
  const metin = String(aciklama || '').trim();
  if (!metin) throw new AsistanHatasi('gecersiz', 'açıklama boş');
  if ([...metin].length > ACIKLAMA_AZAMI) throw new AsistanHatasi('gecersiz', `açıklama ${ACIKLAMA_AZAMI} karakteri geçiyor`);

  const oturum = await baslat(sayfa, token, bekle);

  await cagir(sayfa, token, oturum, 'execute', { event: 'GET_GENERIC_STATE', isMainTopic: true, hiddenEvent: null, componentsId: TESLIM_EDILEN_BILESEN, genericStateEvent: 'GET_MEAL_ORDER_PROBLEMS', data: {} });
  await bekle();
  const liste = await cagir(sayfa, token, oturum, 'execute', { event: 'GET_SHIPMENTS_FOR_MISSING_RECEIPT', isMainTopic: true, hiddenEvent: null, componentsId: null, genericStateEvent: null, data: { promptTerminationEvent: null } });
  const teslimatlar = bilesen(liste, 'Shipments')?.shipments || [];
  const t = teslimatlar.find((s) => String(s.orderId) === String(siparisNo));
  if (!t) {
    throw new AsistanHatasi('teslimat_yok', `asistan listesinde ${siparisNo} yok (${teslimatlar.length} teslimat listelendi)`);
  }
  const teslimatNo = String(t.shipmentNumber);

  // Aynı teslimata talep açılmışsa ikinci kez açılmaz.
  const onceki = (await talepler(sayfa, token, bekle, oturum).catch(() => [])).find((x) => x.teslimat_no === teslimatNo);
  if (onceki) return { durum: 'zaten_var', teslimat_no: teslimatNo, restoran: t.boutiqueName ?? null, talep: onceki };

  await bekle();
  const bilgi = await cagir(sayfa, token, oturum, 'execute', {
    event: 'GET_MEAL_MISSING_RECEIPT_PROBLEM_INFO',
    data: { orderId: String(t.orderId), shipmentNumber: t.shipmentNumber, orderNumber: t.orderNumber, channelId: 4, promptTerminationEvent: null },
    requestItem: { ...t, selected: true, date: new Date().toISOString() },
  });
  if (kuru) return { durum: 'kuru', teslimat_no: teslimatNo, restoran: t.boutiqueName ?? null, adim: bilgi.currentState ?? null, ekran: metinler(bilgi) };

  await bekle();
  const sonuc = await cagir(sayfa, token, oturum, 'execute', { event: 'GET_MEAL_CREATE_TICKET', eventLabel: 'ActionSelect', data: { description: metin } });
  const mesaj = metinler(sonuc).join(' ');
  if (!/talebin oluşturuldu/i.test(mesaj)) {
    throw new AsistanHatasi('talep_acilmadi', `asistan talebi onaylamadı: ${(mesaj || sonuc.currentState || '').slice(0, 200)}`);
  }
  await bekle();
  const kayit = (await talepler(sayfa, token, bekle).catch(() => [])).find((x) => x.teslimat_no === teslimatNo) ?? null;
  return { durum: 'acildi', teslimat_no: teslimatNo, restoran: t.boutiqueName ?? null, mesaj, talep: kayit };
}
