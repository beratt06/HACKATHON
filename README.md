# 🛍️ Trendyol AI Shopping Assistant

Trendyol ürün sayfalarında yapay zeka destekli alışveriş asistanı. Yorumları analiz eder, beden önerir, sahte yorumları tespit eder ve satıcıları karşılaştırır.

## ✨ Özellikler

- **Ürün Analizi**: Yorumları okuyarak genel bir değerlendirme sunar
- **AI Skor**: Ürüne 1-10 arası puan verir
- **Artılar & Eksiler**: Ürünün güçlü ve zayıf yönlerini listeler
- **Sahte Yorum Tespiti**: Şüpheli yorum kalıplarını analiz eder
- **Beden Önerisi**: Boy/kilo bilgisine göre beden tavsiyesi verir
- **Satıcı Karşılaştırması**: En uygun satıcıyı belirler
- **AI Sohbet**: Ürün hakkında soru sorabilirsiniz

## 🏗️ Proje Yapısı

```
trendyol extension/
├── backend/
│   ├── main.py              # FastAPI sunucu
│   ├── ai_service.py        # LLM entegrasyonu (Ollama)
│   ├── models.py            # Pydantic modeller
│   └── requirements.txt     # Python bağımlılıkları
├── extension/
│   ├── manifest.json         # Chrome Extension manifest (v3)
│   ├── content.js            # Content script (UI + veri çekme)
│   ├── styles.css            # Extension stilleri
│   ├── icon48.png            # Extension ikonu
│   └── icon128.png           # Extension ikonu
├── .env.example              # Ortam değişkenleri örneği
└── README.md
```

## 🚀 Kurulum

### Gereksinimler

- Python 3.10+
- [Ollama](https://ollama.ai/) veya uyumlu bir LLM API
- Google Chrome veya Chromium tabanlı tarayıcı

### Backend

```bash
cd backend
pip install -r requirements.txt
```

`.env.example` dosyasını `.env` olarak kopyalayıp ayarlarınızı yapın:

```bash
cp .env.example .env
```

Sunucuyu başlatın:

```bash
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

### Chrome Extension

1. Chrome'da `chrome://extensions` adresine gidin
2. **Geliştirici Modu**'nu açın (sağ üst köşe)
3. **Paketlenmemiş öğe yükle** butonuna tıklayın
4. `extension/` klasörünü seçin
5. Trendyol'da herhangi bir ürün sayfasına gidin

## ⚙️ Yapılandırma

| Değişken | Varsayılan | Açıklama |
|----------|-----------|----------|
| `OLLAMA_BASE_URL` | `http://localhost:11434/api/generate` | LLM API endpoint |
| `MODEL_NAME` | `gpt-oss:120b-cloud` | Kullanılacak model |

## 📝 Lisans

Bu proje eğitim amaçlı geliştirilmiştir.
