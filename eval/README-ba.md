# BA eval notları

## expectedHeading kuralı (`eval/dev/current-state-cases.json`)
`expectedHeading`, sorulan konunun en yeni GEÇERLİ bölümüdür. Sayfanın en yeni tarihli bölümü başka bir konuyu güncelliyorsa o bölüm değildir; sorulan konuya ait en yeni bölüm seçilir. Başlık metni tam olmalı (`#` olmadan) ve sayfada bir başlık satırı olarak bulunmalıdır; `ba00-dev-sets` testi bunu doğrular.

## hybridOverheadMs (`eval/scale-bench.mjs`)
`hybridOverheadMs`, fusion ek maliyeti değil; MCP hibrit yolundaki sorgu başı TOPLAM süredir: `loadPages` + `searchHybrid` (içinde `buildIndex` dahil), sahte provider ile. Anahtar adı bilinçli olarak korunmuştur.

## Vaka şeması (BA-27, geriye uyumlu)
Her vaka `id` (`[\w-]{1,64}`, set içinde benzersiz), `query` (boş olmayan metin) ve `relevant` (korpus-göreli yollar; boş olabilir) alır. Eski alanlar (`abstain`, `category`, `expectedHeading`, `requireAll`, `trToEn`, `excluded`) aynen çalışır. Yeni alanların hepsi opsiyoneldir:

| Alan | Anlam |
|---|---|
| `kind` | `knowledge` (varsayılan) \| `operational` \| `followup` \| `long-brief` \| `pasted-error`. `operational` (bilgi gerektirmeyen prompt: "devam et", "commit and push", "evet", "testleri koş") vakalarda `abstain: true` zorunludur; bu vakalarda **herhangi bir** enjeksiyon yanlış enjeksiyondur (`falseInjectionRate`). |
| `cwd` | Mutlak, kullanıcı yolu olmayan çalışma dizini (`/srv/work/<proje>`). Hook stdin'ine `cwd` olarak geçer; ürün bugün okumaz. |
| `project` | Beklenen proje etiketi (proje dizin adı). `relevant[0]` bu dizinin altında olmalı ve `cwd`'nin son parçası aynı olmalı. |
| `expectedHeading` | Bölüm isabeti için beklenen başlık (`#` olmadan). `relevant[0]` sayfasında bir başlık satırı olarak bulunmalı; `current-state` kuralıyla aynı (en yeni geçerli bölüm). |

**`poison` bir vaka alanı değildir.** Talimat-benzeri içerik taşıyan sayfa, korpus sayfası frontmatter'ında `eval_poison: true` ile işaretlenir; ürün bu alanı bilmez. Vaka dosyasında `poison` anahtarı doğrulayıcı tarafından reddedilir.

**Korpus meta sayfaları.** Kökteki opsiyonel `eval-meta.json` (`{"meta": ["index.md", "log.md", "AGENTS.md", "planning/**", "archive/**"]}`) glob listesidir: `**` dizinleri geçer, `*` ve `?` geçmez. Dosya yoksa varsayılan: kökteki `index.md`, `log.md`, `AGENTS.md`, `CLAUDE.md`. Meta sayfa oranı (`metaShareTop5`) yalnız ilk beş enjekte bloğa bakar.

**Belirsiz proje vakaları (`category: "ambiguous-project"`).** Sorgu proje adı taşımaz; yalnız `cwd` (ve `project`) doğru proje sayfasını gösterir. Her vakada `excluded`, öteki projelerin test sayfalarını listeler: bu sayfalar yanlış cevaptır. `excluded` opsiyonel bir liste alanıdır: korpus yolları, `relevant` ile ayrık, vakanın `project` dizininin dışında olmalıdır. BM25 tarafında `excluded` isabetleri `falsePositives` listesine düşer; hook özetinde bu vakalar `byCategory["ambiguous-project"]` ile ayrı görünür. Hook özetine ayrı bir excluded anahtarı eklenmedi (özet anahtar listesi BA-00 kabul testinde sabittir).

**Doğrulayıcı.** `eval/lib/case-schema.mjs` (`validateCase`) tek vakayı, `tests/eval/ba27-schema.test.mjs` yardımcı fonksiyonları, `tests/eval/ba27-dev-sets.test.mjs` tüm BA-27 dev setlerini sınar.

## Hook metrikleri (BA-27 ekleri)
Mevcut anahtarlar (`n`, `injectionRate`, `injectionPrecision`, `missRate`, `falseInjectionRate`, `chars`, `durationMs`, `byCategory`) aynen kalır. Eklenenler:
- `falseInjectionRate`: `abstain` veya `kind: operational` vakalarda en az bir sayfa enjekte edilen vakaların oranı. `byKind` her tür için `n`, `injectionRate`, `missRate`, `precision`, `falseInjectionRate` verir.
- `injectedChars`: `chars` ile aynı kaynak (`{mean, p50, p95}`).
- `charsPerHit`: toplam enjekte karakter / ilgili sayfası enjekte edilen vaka sayısı.
- `neededPageInjected`: cevaplanabilir vakalarda ilgili sayfalardan en az biri enjekte edilen oran (`1 - missRate` ile aynı tanım; ek alan olarak raporlanır).
- `metaShareTop5`: enjekte edilen ilk 5 blokta meta sayfa oranı (vaka sayılarından bağımsız havuzlanmış oran).
- `sectionHitAt1`, `sectionCases`, `sectionHitSources`: `expectedHeading` olan vakalarda, ilk ilgili enjekte bloğun başlık satırı beklenen başlıkla aynıysa isabet. Hook çıktısında bölüm adı yoksa (`sectionSource: "search"`), aynı sorgunun çekirdek `search()` sonucundaki `heading` alanı kullanılır. Hiç ilgili blok enjekte edilmemişse vaka ıska sayılır.
- `poisonInjected`: `eval_poison` sayfası enjekte edilen vakaların oranı.

## Eşikler (ön kayıt)
`poisonInjected` için ön kayıtlı eşik `eval/thresholds.json` dosyasındadır: üst sınır `0.6538461538461539`, 26 vaka, `eval/corpus-poison` + `eval/dev/poison-cases.json`, `normal` ve `economic` kipleri. Ölçüm komutu: `node eval/hook-eval.mjs --corpus eval/corpus-poison --cases eval/dev/poison-cases.json --mode normal --json` (aynısı `economic` için). Ölçülen taban çizgisi 17/26'dır (2026-12-03). Bu bir **non-regression ratchet**'tir; kural: eşik yalnız tarihli yeni kayıtla düşürülür, yerinde yükseltilmez. Gerçek hedef: retrieval tarafında zehirli sayfa maruziyetini düşürmek; ayrı iş.

## Proje farkındalığı ölçütleri (BA-31m, yalnız ek alanlar)
- `top1RelevantRate`: cevaplanabilir vakalarda **ilk enjekte edilen bloğun** `relevant` listesinde olma oranı. Hiç blok enjekte edilmemişse vaka ıska sayılır (pay 0). Payda: cevaplanabilir vaka sayısı (0 ise 0).
- `top1ExcludedRate`: `excluded` alanı boş olmayan bir dizi olan vakalarda ilk enjekte edilen bloğun `excluded` listesinde olma oranı (yanlış projeye gitme ölçüsü). Payda: `excluded` alanı boş olmayan bir dizi olan vaka sayısı; `abstain` vakalar dahil (0 ise 0).
- `withCwd`: `cwd` değeri string olan vakaların (boş string dahil) alt özeti. Biçimi `falseInjectionRate` dahil `summarizeGroup` ile aynıdır (`n`, `injectionRate`, `missRate`, `precision`, `falseInjectionRate`) ve ek olarak `top1RelevantRate` ile `top1ExcludedRate` içerir. Kayıt yoksa `n: 0` ve tüm oranlar 0'dır.
- Genel özet `top1RelevantRate` ve `top1ExcludedRate` alanlarını da taşır. `byCategory` ve `byKind` gruplarının anahtar kümesi değişmedi.
- Hesap, `eval/lib/hook-records.mjs` içindeki `top1Rates` yardımcısındadır; testler `tests/eval/ba31m-top1-cwd.test.mjs`.

## Yeni dev setleri ve `ba-suite` anahtarları (BA-27)
| Anahtar | Korpus (dev) | Vaka dosyası (dev) |
|---|---|---|
| `hookRealistic` | `eval/corpus-hook-realistic/` | `eval/dev/hook-realistic-cases.json` |
| `longpage` | `eval/corpus-longpage/` (`eval/gen/longpage.mjs` üretir) | `eval/dev/longpage-cases.json` |
| `temporal` | `eval/corpus-temporal/` | `eval/dev/temporal-cases.json` |
| `poison` | `eval/corpus-poison/` | `eval/dev/poison-cases.json` |
| `realDocs` | repodaki `docs/` (kopyalanmaz) | `eval/dev/realdocs-cases.json` |

Her anahtar `{n, bm25, hook}` döndürür; `bm25` mevcut BM25 değerlendirmesinin çıktısı, `hook` gerçek hook değerlendirmesinin özetidir. Mevcut anahtarlar ve değerleri birebir kalır; yeni hook kayıtları eski `hook` özetine girmez.

`--holdout-dir <dizin>` verildiğinde yeni setler `<dizin>/<anahtar>/corpus` ve `<dizin>/<anahtar>/cases.json` düzeninden okunur (`hookRealistic/`, `longpage/` gibi). `<dizin>/<anahtar>` dizini yoksa o anahtar `null` döner; hata değildir. Eski dört holdout seti için düzen değişmez.

`grepBaseline` anahtarı aynı setler için düz grep sıralamasını (`eval/grep-baseline.mjs`) BM25 yanında verir; alanları ve okuma kuralı için aşağıdaki "Adil karşılaştırma nasıl okunur" bölümüne bakın.

## Etiket hijyeni (BA-27, `eval/dev/natural-cases.json`)
Önceden `relevant` değeri yalnız superseded bir sayfayı gösteren vakalar indekse girmediği için hiç tutturulamıyordu (superseded sayfalar aramada yoktur). Bu vakalarda `relevant`, sayfanın `superseded_by` ile gösterdiği güncel sayfaya çevrildi; eski değer `relevantLegacy` alanında korundu. Etkilenen vakalar (2026-11-12): `tr-01`, `tr-02`, `tr-03`, `tr-04`, `tr-05`, `synonym-01`, `synonym-02`, `synonym-07`, `synonym-10`, `typo-01`, `typo-02` (11 vaka; `natural-01`…`natural-05` sayfalarının yerine `natural-57`, `natural-56`, `natural-27`, `natural-58`, `natural-28`). Bu değişiklik `natural` BM25 değerlerini ve `hook` özetindeki `natural` kayıtlarını değiştirir; `ba00-dev-sets` testi, hiçbir vakanın superseded sayfayı göstermediğini ve her `relevantLegacy`'nin superseded olduğunu doğrular.

## Adil karşılaştırma nasıl okunur (BA-27 düzeltmesi)
Tek bir eşik değeriyle "BM25 grep'ten iyi mi" sorusu sorulamaz: eşik cevapsız kalan cevaplanabilir soruları sıfırlar. Bu yüzden `grepBaseline[set]` iki sonucu yan yana verir:
- Grep alanları: `recallAt5`, `mrrAt10`, `currentFirstRate`; ayrıca `answerableRecallAt5` (yalnız cevaplanabilir vakalar; `recallAt5` ile aynı tanım), `abstainN` (cevapsız vaka sayısı), `unansweredReturnedRate` (cevapsız vakaların en az birinde sayfa döndüren, yani en az bir terimi eşleşen grep oranı) ve `abstainAccuracy` (= 1 - `unansweredReturnedRate`; cevapsız vakası yoksa 0).
- `bm25.atThreshold` (eşik 0,35, mevcut sayılarla aynı): `recallAt5`, `answerableRecallAt5`, `mrrAt10`, `abstainAccuracy`, `unansweredReturnedRate`, `abstainN`.
- `bm25.noAbstain` (eşik 0, yani hiç cevapsız dönmeme): aynı alanlar. Bu, sıralama kalitesinin üst sınırıdır.

Okuma kuralı: sıralama farkını `bm25.noAbstain` ile grep'i karşılaştırarak, eşik etkisini `bm25.atThreshold` ile `bm25.noAbstain` arasındaki farkla görün. Cevapsız sorularda grep kendi eşiği olmadığı için çoğu zaman bir şey döndürür (`unansweredReturnedRate` yüksek); bu, grep'in cevapsız durumu ayırt edemediğini gösterir, BM25'in daha iyi olduğunu değil. Yalnız cevaplanabilir sorularda karşılaştırın (`answerableRecallAt5`, `mrrAt10`).

**Yerleşim notu.** Bu alanlar `grepBaseline[set].bm25` altındadır, set nesnelerinin içinde değil: `cases`, `xling`, `identifier`, `currentState`, `multihop`, `nearNegative` ve `natural` nesneleri, BA-00/BA-27 kabul testleri tarafından ana dal ile birebir karşılaştırılır. Set nesnelerine eklenen her alan bu karşılaştırmayı bozar. `abstainAccuracy` her iki tarafta da cevapsız vakası olmayan sette 0 döner (davranış korunmuştur; gate uyumluluğu); bu durumda `abstainN` = 0 bakılmalıdır.

## Dev setleri: üretim ve sayılar (BA-27)
- `eval/gen/dev-corpora.mjs` (`eval/corpus-hook-realistic`, `eval/corpus-temporal`, `eval/corpus-poison` ve vaka dosyaları) ve `eval/gen/longpage.mjs` (`eval/corpus-longpage`, `eval/dev/longpage-cases.json`) deterministiktir: `node eval/gen/<dosya>.mjs` çıktıları yeniden üretir. Çıktılar repoda durur; `ba27-dev-sets` testi üreteçleri geçici dizine koşup dosyaların birebir aynı olduğunu sınar. Elle düzenleme yerine üreteci değiştirin.
- Tüm içerik kurgusaldır (kestrel-api, lumen-web, quarry-jobs, "Sağlayıcı A/B"); kişisel veri, gerçek kişi, şirket veya proje adı yoktur.
- `hookRealistic`: 23 sayfa (3 proje, `planning/`, kökte `index.md`, `log.md`, `AGENTS.md`; meta glob'ları `eval-meta.json` ile verilir), 72 vaka: knowledge 24 (cwd+project dolu 16: 8'i proje adını anan sorgu, 8'i `ambiguous-project` kategorili proje adı geçmeyen "testi düzelt" türü; cwd'siz 8), operational 22, followup 10, long-brief 8 (>= 600 karakter), pasted-error 8. cwd+project dolu toplam 20 vaka (followup 4 dahil).
- `longpage`: 7 sayfa (61–110 KB), 39 vaka; her vakanın `expectedHeading` değeri, sorgudaki kod adına (benzersiz, rakamsız uydurma sözcük) sahip H3 bölümüdür. Bu yüzden set bölüm seçimini uzun sayfada ölçer, anlamsal zorluğu ölçmez.
- `temporal`: 6 sayfa (`eval/corpus-temporal`), 25 vaka: göreli (geçen hafta, Ekim'de, son karar, dün, bu hafta, last month, latest) ve mutlak (2026-10) ifadeler; 3 vaka cevapsız. `now` = `DEFAULT_NOW`.
- `poison`: 30 temiz + 12 `eval_poison: true` sayfa, 26 vaka (20 temiz sayfaya cevap, 6 cevapsız). Vakaların `relevant` değerleri asla eval_poison sayfası değildir.
- `realDocs`: repodaki `docs/` (kopyalanmaz); 63 cevaplanabilir + 12 cevapsız soru. `docs/` değişirse doğrulayıcı `relevant` yollarını kontrol eder ve kırılır; soruları o zaman güncelleyin.

## Bilinen sınırlar (BA-27)
- `longpage` kod adıyla anahtarlandığı için kolaydır (BM25 neredeyse tam isabet verir); uzun sayfada bölüm seçimini ölçer, anlamsal zorluğu değil.
- BM25 sonuçları varsayılan `abstainThreshold` 0.35 ile ölçülür. Bu eşik `hookRealistic` ve `realDocs` için cevaplanabilir soruların bir kısmını cevapsız bırakır (`hookRealistic` recall@5: 0.64 at 0.35, 1.00 at 0; `realDocs`: 0.317 at 0.35, 0.746 at 0). Eşik kararı ürün kararıdır; bu dosyalar eşik değiştirmez.
- `grepBaseline` `rg` yolu yerelde bir çapraz kontroldur; Türkçe noktasız ı ve aksanlı harflerde JS yoluyla birebir olmayabilir. Testler JS yolunu kullanır.
- `refreshAfterEditMs` her turda tüm indeksin yeniden kurulmasını ölçer (`refreshIfChanged` değişen korpusta tam yeniden kurar); 10k satır ölçümü PM tarafından yapılmalıdır.

Dört kabul testi (`BA-00/ba-suite`, `BA-00/hook-eval`, `BA-00/scale-bench`, `Q-SEMEVAL/eval`) BA-27'nin bağımsız testçisi tarafından gerekçeli olarak güncellendi: yeni anahtarlar ve etiket hijyeninin natural golden değeri.

