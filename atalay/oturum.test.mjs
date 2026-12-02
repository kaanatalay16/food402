// node --test atalay/oturum.test.mjs — oturum ölçümü girişli uca bakar; zaman aşımı "giriş düştü" sayılmaz (02.12.2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { oturumOlc } from './tgo-surucu.mjs';
import { TgoHatasi } from './tgo-api.mjs';

test('çerez yoksa girişsiz', async () => {
  assert.deepEqual(await oturumOlc(null, async () => []), { girisli: false, adresler: null });
});

test('girişli uç 200 dönerse girişli', async () => {
  const r = await oturumOlc('jeton', async () => [{ addressName: 'Ev' }]);
  assert.equal(r.girisli, true);
  assert.equal(r.adresler.length, 1);
});

test('çerez var ama sunucu 401 dönerse girişsiz (çerez tek başına yetmez)', async () => {
  const r = await oturumOlc('eski-jeton', async () => { throw new TgoHatasi('giris_gerekli', 'Trendyol Go oturumu kapalı', 401); });
  assert.equal(r.girisli, false);
});

test('yanlış pozitif: zaman aşımı girişsiz sayılmaz, hata olarak yukarı çıkar', async () => {
  await assert.rejects(
    oturumOlc('jeton', async () => { throw new TgoHatasi('zaman_asimi', 'istek zaman aşımına düştü'); }),
    (e) => e.kod === 'zaman_asimi',
  );
});
