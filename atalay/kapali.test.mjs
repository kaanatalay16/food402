// node --test atalay/kapali.test.mjs — kapalı restoranda ürün ayrıntısı 404 döner (02.12.2026, atalay.one #10-#12):
// sürücü bunu "uç değişti" değil "restoran kapalı" diye, çalışma saatiyle bildirir ve sepete dokunmaz.
import test from 'node:test';
import assert from 'node:assert/strict';
import { restoranAcikOlmali } from './tgo-surucu.mjs';
import { urunAyrintisi, menu } from './tgo-api.mjs';

const sahteSayfa = (cevap) => ({ evaluate: async () => cevap });

test('açık restoran geçer', () => {
  assert.doesNotThrow(() => restoranAcikOlmali({ name: 'Metin Usta', status: 'OPEN', closed: false, tempClosed: false }));
});

test('kapalı restoran çalışma saatiyle restoran_kapali fırlatır', () => {
  assert.throws(
    () => restoranAcikOlmali({ name: 'Ataşehir Balık Evi', status: 'CLOSED', closed: true, tempClosed: false, workingHours: '11:15-21:30' }),
    (e) => e.kod === 'restoran_kapali' && e.message.includes('11:15-21:30') && e.ek.calisma_saatleri === '11:15-21:30',
  );
});

test('geçici kapalı restoran da durur', () => {
  assert.throws(() => restoranAcikOlmali({ name: 'X', status: 'OPEN', closed: false, tempClosed: true }), (e) => e.kod === 'restoran_kapali');
});

test('menü kapalılık alanlarını taşır', async () => {
  const m = await menu(sahteSayfa({ status: 200, veri: { restaurant: { info: { id: 5050, name: 'B', status: 'CLOSED', closed: true, tempClosed: false, workingHours: '11:15-21:30' }, sections: [] } }, metin: '' }), 't', 5050, 40.9, 29.1);
  assert.equal(m.info.closed, true);
  assert.equal(m.info.workingHours, '11:15-21:30');
});

test('ürün ayrıntısının get-product-detail 404ü restoran_kapali olur', async () => {
  const cevap = { status: 404, veri: { title: 'Not Found', status: 404, detail: 'request is not successful for get-product-detail external provider' }, metin: '' };
  await assert.rejects(urunAyrintisi(sahteSayfa(cevap), 't', 5050, 1, 40.9, 29.1), (e) => e.kod === 'restoran_kapali' && e.durum === 404);
});

test('yanlış pozitif: başka 404 ya da 500 olduğu gibi kalır', async () => {
  await assert.rejects(
    urunAyrintisi(sahteSayfa({ status: 404, veri: { detail: 'product not found' }, metin: '' }), 't', 5050, 1, 40.9, 29.1),
    (e) => e.kod === 'istek' && e.durum === 404,
  );
  await assert.rejects(
    urunAyrintisi(sahteSayfa({ status: 500, veri: { detail: 'get-product-detail boom' }, metin: '' }), 't', 5050, 1, 40.9, 29.1),
    (e) => e.kod === 'istek' && e.durum === 500,
  );
});

test('açık restoranda ürün ayrıntısı okunur', async () => {
  const d = await urunAyrintisi(sahteSayfa({ status: 200, veri: { productId: 7, productName: 'Izgara Levrek', price: { salePrice: 675 }, components: [] }, metin: '' }), 't', 5050, 7, 40.9, 29.1);
  assert.equal(d.productName, 'Izgara Levrek');
  assert.equal(d.price, 675);
});
