# BrainAtlas

**Kodlama ajanları için atıf yapılabilir, yerel bellek.** BrainAtlas proje bilgisini bir Markdown wiki'de tutar, ilgili pasajları MCP ve prompt hook'ları üzerinden getirir ve ajana tahmin yerine kaynak gösterebileceği kanıtı verir.

[English](README.md) | Türkçe

[![CI](https://github.com/leventozgur/BrainAtlas/actions/workflows/ci.yml/badge.svg)](https://github.com/leventozgur/BrainAtlas/actions/workflows/ci.yml)
[![Sürüm](https://img.shields.io/github/v/release/leventozgur/BrainAtlas?include_prereleases&label=s%C3%BCr%C3%BCm)](https://github.com/leventozgur/BrainAtlas/releases)
[![Lisans: MIT](https://img.shields.io/badge/lisans-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org/)

## Neden BrainAtlas

- **Kanıt, hatırlama değil.** Getirilen her pasaj wiki'deki bir sayfaya bağlanır; ajan bir anıyı kendi cümleleriyle yeniden üretmek yerine kaynağı gösterir.
- **İsteğe bağlı, ölçülmüş semantik arama.** Full profilde ve semantik arama açıkken (varsayılan kapalı; yerel Ollama) bağımsız holdout v2'de (EmbeddingGemma) Türkçe→İngilizce **0/10'dan 8/10'a**, İngilizce→Türkçe **2/10'dan 8/10'a** yükseldi. Zor yakın konulu negatiflerde iyileşme olmadı (önce ve sonra 2/10 çekimser).
- **Prompt hook için yeterince hızlı.** Güncel sürümde 1.316 parçalık indeks 137,5 ms yerine **10,4 ms**'de yükleniyor ve semantik adım 267,5 ms'den **137,6 ms**'ye inerek 350 ms'lik hook bütçesine sığıyor.
- **Yerel öncelikli.** Kasa ve durum verisi makinenizde kalır. Telemetri yoktur ve gizli bilgi filtresi Lite ile Full profillerinde varsayılan olarak açıktır.
- **Ajanlarınızla çalışır.** Claude Code, VS Code'da GitHub Copilot, Codex CLI, Gemini CLI ve Kiro; her istemcinin desteklediği MCP ve hook'lar üzerinden.

BrainAtlas barındırılan bir bilgi servisi, genel amaçlı bir ajan veya ajanın getirilen kanıtı izleyeceği garantisi değildir. Semantik arama, senkronizasyon, yerel panel ve zamanlanmış bakım deneyseldir; bkz. [Profiller](#profiller).

## Nasıl çalışır

1. **Yaz.** Siz ve ajanınız kararları, bulguları ve konvansiyonları yerel bir kasadaki Markdown sayfalarına kaydeder. Sayfalar kaynak taşır, güncellemeler beklenen hash'i taşır.
2. **İndeksle.** BrainAtlas bir BM25 indeksi kurar. Full profili Ollama üzerinden yerel embedding ekleyebilir; bunlar ikili bir sidecar'da önbelleklenir.
3. **Getir.** MCP araçları ve prompt hook'ları sınırlı sayıda atıflı pasaj döndürür; ajan projenin kanıtından başlar.

```mermaid
flowchart LR
  A[Kodlama ajanı] -- prompt --> B[BrainAtlas hook]
  B --> C[(Markdown wiki + indeks)]
  C -- atıflı pasajlar --> B
  B -- bağlam --> A
  A -- yazma --> C
```

## Hızlı başlangıç

Gereksinimler: macOS veya Linux, Node.js 20 veya üzeri ve imza doğrulaması için `ssh-keygen`. Semantik arama ayrıca yerel bir [Ollama](https://ollama.com/) kurulumu gerektirir; aşağıdaki Lite hızlı başlangıcı Ollama kullanmaz.

### Yapay zekâ ajanınızla (önerilen)

Claude Code, Codex, VS Code'da Copilot Chat, Gemini CLI veya Kiro'yu açın ve şu mesajı yapıştırın:

```text
https://raw.githubusercontent.com/leventozgur/BrainAtlas/main/docs/agent-install.md adresini oku ve
yönergeyi izleyerek BrainAtlas'ı bu bilgisayara kur; zaten kuruluysa güncelle. Sürüm imzasını doğrula,
her seçimden ve değişiklikleri uygulamadan önce bana sor, her adımın sonucunu bildir.
```

Ajan Node.js'i kontrol eder, sürümü indirir, imzasını ve sağlama toplamlarını doğrular; vault klasörünü, profili, ajanları ve kanalı size sorar; ajan yapılandırmasında yapacağı değişiklikleri uygulamadan önce gösterir ve `brainatlas doctor` çalıştırır. Güncellemek için daha sonra aynı mesajı kullanın. Bitince ajan oturumlarınızı kapatıp yeniden açın ve güven istemlerini onaylayın. Ajanın izlediği yönerge [docs/agent-install.md](docs/agent-install.md) dosyasındadır; ajanın tam olarak ne çalıştıracağını görmek isterseniz önce onu okuyun.

### Çevrimiçi

Sürümler [GitHub Releases](https://github.com/leventozgur/BrainAtlas/releases) üzerinde yayımlanır. En yeni sürümden `brainatlas-<sürüm>-distribution.tar.gz` dosyasını indirin, boş bir klasöre çıkarın ve yükleyiciyi o klasörden çalıştırın:

```sh
sh install.sh --from brainatlas-<sürüm>-lite.tgz --allowed-signers release/allowed_signers --yes
brainatlas init --profile lite --agents claude-code,copilot-vscode,kiro
brainatlas doctor
```

`<sürüm>` yerine baştaki `v` olmadan sürüm numarasını yazın (örneğin `0.1.0-rc.24`). Full profili için `brainatlas-<sürüm>-full.tgz` kullanın. Yükleyici imzalı sağlama toplamlarını doğrular; ilk kurulumdan önce bakımcı parmak izi `SHA256:PPcml0QiRHQJrtPnqWMXF77PgJhPT27GOHboOMJCw40` değerini `release/allowed_signers` ile karşılaştırın.

### Çevrimdışı

Dağıtım klasörünün tamamını güvendiğiniz bir kaynaktan alın, arşivi boş bir klasöre çıkarın ve aynı komutları çalıştırın. Kurmadan önce `SHA256SUMS.sig` ve `SHA256SUMS` dosyalarını doğrulayın; imzası veya sağlama toplamları uyuşmayan bir klasörü kullanmayın.

### Doğrulama

`install.sh`, `SHA256SUMS.sig` dosyasını `brainatlas-release` kimliği ve ad alanıyla `release/allowed_signers` dosyasına karşı `ssh-keygen -Y verify` ile otomatik olarak doğrular, ardından arşivi çıkarmadan önce her dosyanın SHA-256 değerini denetler. `--insecure-skip-signature` imza kontrolünü atlar ve yalnızca bu riski açıkça kabul ettiğinizde kullanılmalıdır.

Bir dağıtımı elle doğrulamak için çıkarılan klasörde şu komutları çalıştırın:

```sh
ssh-keygen -Y verify -f release/allowed_signers -I brainatlas-release -n brainatlas-release -s SHA256SUMS.sig < SHA256SUMS
shasum -a 256 -c SHA256SUMS   # macOS
sha256sum -c SHA256SUMS       # Linux
```

Bakımcı imza anahtarının parmak izi `SHA256:PPcml0QiRHQJrtPnqWMXF77PgJhPT27GOHboOMJCw40`; `release/allowed_signers` ile karşılaştırın.

## Desteklenen ajanlar

| Ajan | Bu depodaki entegrasyon | Güven incelemesi |
|---|---|---|
| Claude Code | MCP, prompt ve oturum başlangıç hook'ları, yönetilen `CLAUDE.md` işaretçisi | Planlanan MCP, hook ve talimat değişikliklerini inceleyin. |
| GitHub Copilot in VS Code | MCP, oturum başlangıç hook'u, yönetilen talimatlar | Prompt başına hook desteklenmiyor; oturum başlangıcı ve pull-mode MCP kullanılır. Global talimat yolu doğrulanmamıştır. |
| Kiro | MCP, steering dosyası, prompt hook'u | Prompt tetikleyicisinin adı ve uyumluluğu doğrulanmamıştır; güvenmeden önce inceleyin. |
| Codex CLI | MCP ve yönetilen talimat işaretçisi; hook desteği adaptöre bağlıdır | MCP ve talimat yapılandırmasını inceleyin. |
| Gemini CLI | MCP, yönetilen talimat işaretçisi, `BeforeAgent` ve `SessionStart` hook'ları | Gerekirse Gemini `/hooks` panelinden hook girdilerini etkinleştirin. |

Adaptörler ajan yapılandırmasını oluşturabilir veya değiştirebilir. Planı ve güven incelemesini inceleyin, ardından ajanın MCP sunucusunu ve talimatları yüklediğini doğrulayın. Bkz. [Ajan kurulumu](docs/user/agents.md).

## Profiller

| Profil | İçerik | Notlar |
|---|---|---|
| Lite | Yalnızca çekirdek; isteğe bağlı modül yok | Gizli bilgi filtresi açık, telemetri kapalı. Başlangıç için önerilir. |
| Full | Çekirdek ve seçilen sürümde Full için işaretli modüller | Semantik arama, senkronizasyon, makbuzlar ve sıkı metadata kontrollerini ekler. Kullanılabilirlik sürüm içeriğine bağlıdır. |

Semantik arama deneyseldir ve varsayılan olarak kapalıdır; yerel Ollama gerektirir ve Lite'ta yer almaz. Klasör senkronizasyonu deneyseldir. Git, Dropbox ve klasör senkronizasyonu, yerel panel (`brainatlas ui`) ve `maintain-schedule` sürümler arasında değişebilir. İsteğe bağlı işlevleri açmadan önce modül durumunu inceleyin; bkz. [Retrieval](docs/user/retrieval.md) ve [Semantik arama](docs/user/semantic.md).

## Güvenlik

Kasa ve durum verisi yereldir. BrainAtlas'ta telemetri yoktur ve çekirdek yapılandırma telemetriyi false olarak ayarlar. Gizli bilgi filtresi desteklenen yazmalardan önce içeriği tarar ve Lite ile Full profillerinde kapatılamaz; yalnızca custom profil `brainatlas config set safety.secretFilter false` ile yazma retlerini kapatabilir, çıktı maskeleme, yol engelleme kuralları ve senkronizasyon taramaları açık kalır. Varsayılan yol engelleme kuralları hassas konumları ve dosyaları engeller. Hook'lar sınırlı bağlam döndürür ve metrikleri prompt metnini, sayfa içeriğini, yolları ve ham oturum kimliklerini içermez. İsteğe bağlı senkronizasyon aktarımları kasa verisini yalnızca siz yapılandırdığınızda taşır.

Bkz. [Güvenlik](SECURITY.md), [Sync](docs/user/sync.md) ve [sözleşmeler](docs/contracts/).

## Güncelleme ve kaldırma

En yeni sürümü bulmak ve indirme, doğrulama ve kurulum komutlarını yazdırmak için `brainatlas update --check` çalıştırın; hiçbir şey indirmez. Doğrulanmış bir arşivden `brainatlas update --from <archive>` ile güncelleyin. Yeni sürüm sağlık kontrolünden geçemezse CLI önceki sürümü geri yükler. Önceki sürüm için `brainatlas rollback`, kurulu belirli bir sürüm için `brainatlas rollback --to VERSION` kullanın.

Ajanla güncellemek için [Hızlı başlangıç](#hızlı-başlangıç) bölümündeki mesajı yeniden kullanın; ajan kurulu sürümü algılar, en yeni sürümü denetler ve uygulamadan önce sorar. Kaldırma bilinçli olarak insan tarafından çalıştırılır: ajan talimatları dosya silmeyi yasaklar, bu yüzden `brainatlas uninstall` komutunu kendiniz çalıştırın. Komut yönetilen kurulumu ve adaptör değişikliklerini kaldırır; kasa korunur. Uygulamadan önce desteklenen yerlerde `--plan` çıktısını inceleyin.

## İlgili çalışmalar ve atıflar

BrainAtlas, diğer araçların özellikleri değiştiği ve bağımsız olarak doğrulanmadığı için özellik karşılaştırması yayımlamaz. Bu bölüm projenin üzerine kurulduğu fikirleri ve kodu kaydeder.

- Andrej Karpathy'nin popülerleştirdiği LLM Wiki yaklaşımı: LLM tarafından bakımı yapılan bir wiki veya not koleksiyonu fikri; bu çalışmadan kod kullanılmamıştır.
- Microsoft llmwiki core (bu depoda vendor'lanmış, MIT; bkz. [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)).
- avenoxbeyin (https://github.com/avenoxai/avenoxbeyin): yalnızca tasarım desenleri (BM25 `k1=1.5` ve `b=0.75`, vault-id hash deseni, sürüm ve kurulum desenleri), MIT, kod kopyalanmamıştır; bkz. [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

## Belgeler

- [Yapay zekâ ajanıyla kurulum ve güncelleme](docs/agent-install.md)
- [Sürümleri kurma ve doğrulama](docs/user/install.md)
- [Ajan entegrasyonları ve güven incelemesi](docs/user/agents.md)
- [CLI referansı](docs/user/cli.md)
- [Yapılandırma](docs/user/configuration.md)
- [Retrieval davranışı ve ölçülen kalite](docs/user/retrieval.md)
- [Semantik arama (deneysel)](docs/user/semantic.md)
- [Senkronizasyon davranışı (deneysel)](docs/user/sync.md)
- [Bakım raporu](docs/user/maintain.md)
- [Salt okunur Wiki CLI](docs/user/wiki-cli.md)
- [CLI kanalı](docs/user/cli-channel.md)
- [Uzun sayfaları sıkıştırma](docs/user/compact.md)
- [Kullanım özeti ve geri bildirim](docs/user/usage.md)
- [Yerel panel (deneysel)](docs/user/ui.md)
- [Sorun giderme](docs/user/troubleshooting.md)

## Sürüm notları ve katkı

- [Sürüm notları](CHANGELOG.md)
- [Katkı](CONTRIBUTING.md)

## Lisans

MIT. Bkz. [LICENSE](LICENSE).
