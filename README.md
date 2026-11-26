# İplik İzlenebilirlik — test sürümü

Bu uygulama tekstüre iplik üretiminde hammadde lotundan sevk edilmiş koliye kadar izlenebilirlik için hazırlanmış bir web uygulamasıdır.

## Kapsanan ilk akış

1. Hammadde ve ambalaj satın alma kabulü, tedarikçi lotu ve depo stokları
2. Mamul reçetesi, iş emri, iş emrine sabitlenen hammadde lotları ve malzeme talebi
3. Hammadde deposu ile işletme deposu arası kısmi/fazla transfer ve iade
4. Tek makineye bağlı iş emrinde, takım başına 144 benzersiz Code 39 bobin etiketi
5. Opsiyonel çorap örme seansı; standart bobin, araba ve diziliş sırası kaydı
6. Bobin bazlı tefrik; hata kodu ve birinci/ikinci kalite sınıflandırması
7. Aynı stok kodu, kalite sınıfı ve mamul lotu kuralıyla koli oluşturma
8. Koli tartımıyla mamul stoğu, reçeteye bağlı hammadde ve ambalaj tüketimi
9. Koli bozma, ambalaj firesi ve yeniden kolileme
10. Pazarlama siparişi ve koli barkodu okutularak sevkiyat

Başlangıç verilerinde denemek için `IPLIK-001` mamul kartı ve R1 reçetesi bulunur:

| 1.000 gr mamul için | Miktar |
| --- | ---: |
| HAM-001 | 150 gr |
| HAM-002 | 850 gr |

## Yerel çalışma

PowerShell’de proje klasöründe:

```powershell
.\run.ps1
```

Ardından tarayıcıdan `http://localhost:8000` adresini açın. İlk çalıştırmada `data/production.db` otomatik oluşur. Başlangıç lotları ve örnek stok kartları yalnızca deneme kolaylığı içindir.

## Docker ile test sunucusuna kurulum

Docker’ın kurulu olduğu test sunucusunda:

```bash
docker compose up -d --build
```

Uygulama varsayılan olarak `http://SUNUCU_ADRESI:8000` adresinde açılır. SQLite verisi Docker volume içinde kalır. Düzenli yedek için volume içindeki `production.db` dosyasını uygulama kapalıyken veya dosya tutarlı biçimde kopyalayın.

## Geçiş notu

Bu ilk test sürümü tek sunucu için SQLite kullanır. Firma sunucusuna canlı geçişten önce kullanıcı yetkileri, günlük yedekleme, HTTPS, etiket yazıcı ayarları, gerçek hata kodları ve PostgreSQL veritabanı geçişi tamamlanmalıdır. Test sürümünü internet üzerinde parola koruması olmadan herkese açık yayınlamayın.
