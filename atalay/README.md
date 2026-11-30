# atalay/ — Trendyol Go sürücüsü (atalay.one yemek sistemi)

Food402'nin uçları (bkz. THIRD_PARTY_NOTICES) kalıcı tarayıcının içinden çağrılır; MCP sunucusu (src/) kullanılmaz,
npm paketi kurulmaz, TGO kimlik bilgisi hiçbir dosyaya yazılmaz. atalay.one `App\Services\Yemek\TrendyolGoSurucusu`
bu betiği `node atalay/tgo-surucu.mjs <komut>` ile çağırır, tek satır JSON okur.

Sipariş (`siparis-ver`) yalnız atalay.one'ın Kaan'ın "Onayla" dokunuşuyla yazdığı tek kullanımlık onay dosyasıyla
çalışır; dosya okunur okunmaz silinir, ödeme sayfasındaki toplam onaylanandan farklıysa ödeme yapılmaz.

Canlıda doğrulanan (30.11.2026, girişsiz): restoran arama, menü, ürün ayrıntısı ve seçenek kurma.
Girişten sonra doğrulanacak: adresler, sepet, ödeme hazırlığı, kayıtlı kartlar, sipariş ve durum.
