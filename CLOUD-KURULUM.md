# Bulut kurulumu

Hedef sunucu Ubuntu 24.04, x86-64, 2 vCPU, 4 GB RAM ve en az 40 GB disk.
Hetzner Cloud Docker CE uygulama imajı Docker kurulu olarak açılabilir.

1. Sunucuyu kendi bulut hesabınızda oluşturun. Güvenlik duvarında 80 ve 443 portlarını açın. SSH için 22 portunu yalnız yönetici IP adresine açın.
2. Alan adınızın A kaydını sunucunun IPv4 adresine yönlendirin.
3. Paketi sunucuda uygulamaya ayrılan bir klasöre çıkarın.
4. Bu klasörde aşağıdaki komutları çalıştırın.

```bash
mkdir -p server-data
cp .env.cloud.example .env
docker run --rm -it caddy:2 caddy hash-password
```

Komutun istediği parolayı girin. Ürettiği özeti .env dosyasındaki APP_PASSWORD_HASH alanına tek tırnak içinde yazın. APP_DOMAIN ve APP_USER alanlarını doldurun.

## Mevcut verinin aktarılması

Yerel programı Ctrl+C ile durdurun. Kullandığınız programın data/production.db dosyasını sunucudaki server-data/production.db konumuna kopyalayın. Sunucuyu daha sonra başlatın.

```bash
docker compose --env-file .env -f compose.cloud.yml up -d --build
docker compose --env-file .env -f compose.cloud.yml ps
```

Tarayıcıdan https://ALAN_ADINIZ adresini açın. Kullanıcı adı ve parolayı tarayıcının giriş penceresine girin. Alan adının sunucuya yönlenmesi ve 80/443 portlarının erişilebilir olması halinde Caddy HTTPS sertifikasını alır.

## Tutarlı veritabanı yedeği

```bash
mkdir -p backups
docker compose -f compose.cloud.yml exec -T app python -c "import sqlite3; from datetime import datetime; p='/var/lib/production-traceability/backup-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'.db'; source=sqlite3.connect('/var/lib/production-traceability/production.db'); target=sqlite3.connect(p); source.backup(target); target.close(); source.close(); print(p)"
```

Yedek dosyası server-data klasöründe oluşur. Yedekleri ayrıca sunucu dışındaki bir konuma kopyalayın.

Bu sürüm tek sunucuda SQLite ve ortak giriş hesabı kullanır. Kullanıcı bazlı roller henüz uygulanmadı. Docker kurulumu geliştirme bilgisayarında çalıştırılarak doğrulanmadı.
