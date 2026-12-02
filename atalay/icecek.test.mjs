// node --test atalay/icecek.test.mjs — zorunlu içecek grubunda ayran kendiliğinden seçilmez (Kaan, 02.12.2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { secimleriKur } from './tgo-surucu.mjs';

const kural = { yasak: ['ayran', 'kola', 'soda'], tercih: ['su', 'maden suyu'] };
const grup = (options) => ({ productName: 'Menü', components: [{ modifierGroupId: 1, title: 'İçecek Seçimi', minSelections: 1, maxSelections: 1, options }] });

test('istemiyorum varsa o seçilir', () => {
  const r = secimleriKur(grup([{ id: 1, name: 'Ayran', price: 0, selected: true }, { id: 2, name: 'İçecek İstemiyorum', price: 0 }]), [], kural);
  assert.equal(r.secimler[0].ad, 'İçecek İstemiyorum');
});

test('istemiyorum yoksa önceden seçili ayran yerine su seçilir', () => {
  const r = secimleriKur(grup([{ id: 1, name: 'Ayran', price: 0, selected: true }, { id: 3, name: 'Su (500 ml)', price: 0 }]), [], kural);
  assert.equal(r.secimler[0].ad, 'Su (500 ml)');
  assert.equal(r.secimler[0].otomatik, true);
});

test('su yoksa ücretli maden suyu ücretsiz ayrana tercih edilir', () => {
  const r = secimleriKur(grup([{ id: 1, name: 'Ayran', price: 0 }, { id: 5, name: 'Maden Suyu', price: 5 }]), [], kural);
  assert.equal(r.secimler[0].ad, 'Maden Suyu');
});

test('yalnız yasak içecek varsa seçim Kaan\'a sorulur', () => {
  assert.throws(() => secimleriKur(grup([{ id: 1, name: 'Ayran', price: 0 }, { id: 2, name: 'Kola', price: 0 }]), [], kural), (e) => e.kod === 'secenek_gerekli' || /seçimi gerekli/.test(e.message));
});
