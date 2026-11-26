# İplik İzlenebilirlik — Firebase Spark Kurulumu

Bu klasör, İplik İzlenebilirlik uygulamasının tamamen **Firebase Hosting + Authentication + Cloud Firestore** üzerinde (ücretsiz Spark plan uyumlu) çalışan sürümünü içerir.

- **Proje:** `yarn-prod-d454f`
- **Canlı Adres:** `https://yarn-prod-d454f.web.app`
- **Firestore Bölgesi:** `europe-west3` (Frankfurt)

## Kapsanan tüm modüller
- E-posta / parola ile yetkili girişi (`authorizedUsers` izin listesi)
- İlk girişte otomatik başlangıç verisi (depolar, stok kartları, R1 reçete, ambalaj kuralları, hata kodları ve başlangıç stokları)
- Stok tanımları (ekleme ve düzenleme), reçete sürümleri, satın alma kabulü
- İş emri oluşturma, hammadde lot sabitleme ve depo transfer / iade
- Takım oluşturma ve 144 benzersiz Code 128 bobin barkod etiketi yazdırma (`/labels/team/{id}`)
- Kaliteye transfer, çorap örme ve tefrik (tekil bobin veya 144 bobinlik takım bazlı)
- Koli oluşturma, bobin ekleme, tartım / kapatma (otomatik reçete + ambalaj tüketimi), koli etiketi (`/labels/carton/{barcode}`) ve koli bozma (ambalaj firesi)
- Satış siparişi ve koli barkoduyla sevkiyat
- Takım durum raporu, stok hareket raporu ve kalite raporu (arama ve sütun filtreli)

## İlk kullanıcı yetkilendirme adımları

Güvenlik gereği yalnızca izin verilen kullanıcılar sisteme erişebilir:

1. **Firebase Console > Authentication > Sign-in method** ekranında **Email/Password** sağlayıcısının etkin olduğundan emin olun.
2. **Authentication > Users** bölümünden yeni kullanıcı ekleyin (e-posta ve parola) ve kullanıcının **User UID** değerini kopyalayın.
3. **Firestore Database > Data** bölümünde `authorizedUsers` koleksiyonunu oluşturun.
4. Belge kimliği (**Document ID**) olarak kopyaladığınız **UID** değerini girin ve alan olarak:
   - `enabled` (`boolean`): `true`
   ekleyip kaydedin.
5. `https://yarn-prod-d454f.web.app` adresinden giriş yapın. İlk girişte örnek başlangıç verileri otomatik oluşturulur.

## Yeniden dağıtım (Deploy)

`firebase` klasörü içinde:

```powershell
npx -y firebase-tools@latest deploy --project yarn-prod-d454f --only firestore:rules,hosting
```
