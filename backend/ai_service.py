import os
import json
import httpx
import logging
import asyncio
import re
from dotenv import load_dotenv

load_dotenv()

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/api/generate")
MODEL_NAME = os.getenv("MODEL_NAME", "gpt-oss:120b-cloud")

# Configure logging
logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)


async def _call_ollama(prompt: str, retries: int = 2) -> dict:
    payload = {
        "model": MODEL_NAME,
        "prompt": prompt,
        "stream": False,
        "format": "json"
    }

    async with httpx.AsyncClient(timeout=120.0) as client:
        for attempt in range(retries + 1):
            try:
                response = await client.post(OLLAMA_BASE_URL, json=payload)
                response.raise_for_status()
                data = response.json()
                raw_text = data.get("response", "{}").strip()

                # Extract JSON block using regex if text contains markdown or extra characters
                json_match = re.search(r'\{.*\}|\[.*\]', raw_text, re.DOTALL)
                if json_match:
                    raw_text = json_match.group(0)

                # Clean possible markdown blocks
                if raw_text.startswith("```"):
                    raw_text = re.sub(r'^```(json)?\s*', '', raw_text)
                    raw_text = re.sub(r'\s*```$', '', raw_text)
                raw_text = raw_text.strip()

                try:
                    return json.loads(raw_text)
                except json.JSONDecodeError:
                    if attempt < retries:
                        logger.warning(f"JSON Parse Error (Attempt {attempt+1}/{retries+1}), retrying...")
                        await asyncio.sleep(1)
                        continue
                    else:
                        logger.error(f"JSON Parse Error. Raw text returned: {raw_text[:500]}")
                        return {}

            except httpx.HTTPError as e:
                if attempt < retries:
                    logger.warning(f"Error calling Ollama API (Attempt {attempt+1}/{retries+1}), retrying: {e}")
                    await asyncio.sleep(2)
                else:
                    logger.error(f"Permanent error calling Ollama API: {e}")
                    return {}
            except Exception as e:
                logger.error(f"Unexpected error: {e}")
                return {}
    return {}


async def analyze_product(product_data: dict) -> dict:
    description = product_data.get('description', '') or ''
    reviews_list = product_data.get('reviews', [])
    reviews_texts = [r.get('text', '') for r in reviews_list if r.get('text')]

    prompt = f"""
    Sen Trendyol'da alışveriş yapan kullanıcılara yardımcı olan profesyonel bir yapay zeka alışveriş asistanısın.
    TÜM YANITLARINI KUSURSUZ BİR TÜRKÇE İLE VERMELİSİN. Kesinlikle İngilizce veya başka bir dil kullanma.

    Aşağıdaki ürün bilgilerini ve kullanıcı yorumlarını çok detaylı analiz et.

    Ürün Adı: {product_data.get('title')}
    Açıklama: {description[:800]}
    Fiyat: {product_data.get('price')}
    Toplam Yorum Sayısı: {len(reviews_texts)}

    Kullanıcı Yorumları:
    {json.dumps(reviews_texts[:30], ensure_ascii=False)}

    Aşağıdaki görevleri yerine getir:

    1. YORUM ANALİZİ: Tüm yorumları oku ve genel bir özet çıkar. Ürünün kalitesi, performansı ve kullanıcı memnuniyeti hakkında bilgi ver.
    2. EN ÇOK ÖVÜLEN ÖZELLİK: Yorumlarda en sık olumlu bahsedilen özelliği belirle.
    3. EN ÇOK ŞİKAYET EDİLEN ÖZELLİK: Yorumlarda en sık olumsuz bahsedilen özelliği belirle.
    4. POZİTİF/NEGATİF ORAN: Yorumların kaçının pozitif, kaçının negatif olduğunu say ve yüzde olarak belirt.
    5. ARTILAR VE EKSİLER: Ürünün artılarını ve eksilerini listele (her biri max 6 madde).
    6. AI SKOR: Ürüne 1-10 arasında bir skor ver. Yorumların, fiyatın ve ürün kalitesinin genel değerlendirmesine göre karar ver.
    7. SKOR AÇIKLAMASI: Neden bu skoru verdiğini 1-2 cümleyle açıkla.
    8. SAHTE YORUM ANALİZİ: Yorumlara bakarak sahte yorum ihtimalini değerlendir. Çok kısa yorumlar, tekrar eden kalıplar, abartılı övgüler olup olmadığını analiz et.
    9. SATIN ALMA ÖNERİSİ: Yorumlara, fiyata ve ürün kalitesine bakarak kullanıcıya bu ürünü alıp almaması gerektiğini kısa ve net bir şekilde öner.

    Aşağıdaki JSON formatında yanıt ver:
    {{
        "summary": "Genel yorum özeti ve ürün değerlendirmesi (3-5 cümle)",
        "most_praised": "En çok övülen özellik",
        "most_complained": "En çok şikayet edilen özellik",
        "positive_ratio": "Örn: Yorumların %75'i pozitif, %25'i negatif",
        "pros": ["artı 1", "artı 2", "artı 3"],
        "cons": ["eksi 1", "eksi 2", "eksi 3"],
        "score": "8/10",
        "score_explanation": "Skorun kısa açıklaması",
        "fake_review_warning": "Sahte yorum durumuna dair genel uyarı mesajı",
        "fake_review_details": {{
            "probability": "Düşük / Orta / Yüksek",
            "repeated_reviews": "Tekrar eden yorum kalıpları varsa açıkla, yoksa 'Tespit edilmedi'",
            "short_reviews": "Çok kısa (1-2 kelimelik) yorumların sayısı ve yorumu"
        }},
        "buy_recommendation": "Bu ürünü almalı mısınız sorusuna kısa ve net yanıt (2-3 cümle)"
    }}
    Lütfen sadece eksiksiz, Türkçe ve geçerli JSON formatında yanıt dön. Başka bir açıklama ekleme.
    """

    result = await _call_ollama(prompt)
    if not result:
        return {
            "summary": "Analiz edilemedi.",
            "most_praised": "-",
            "most_complained": "-",
            "positive_ratio": "-",
            "pros": [], "cons": [],
            "score": "0/10",
            "score_explanation": "Analiz başarısız oldu.",
            "fake_review_warning": "Analiz edilemedi.",
            "fake_review_details": {
                "probability": "-",
                "repeated_reviews": "-",
                "short_reviews": "-"
            },
            "buy_recommendation": "Analiz başarısız oldu, karar verilemiyor."
        }
    # Ensure fake_review_details is always a dict
    if "fake_review_details" not in result or not isinstance(result.get("fake_review_details"), dict):
        result["fake_review_details"] = {
            "probability": result.get("fake_review_warning", "-"),
            "repeated_reviews": "Tespit edilmedi",
            "short_reviews": "Tespit edilmedi"
        }
    return result


async def recommend_size(height: str, weight: str, reviews: list, gender: str = "unisex") -> dict:
    prompt = f"""
    Sen profesyonel bir beden danışmanı yapay zeka asistanısın.
    TÜM YANITLARINI KUSURSUZ BİR TÜRKÇE İLE VERMELİSİN. Kesinlikle İngilizce veya başka bir dil kullanma.

    Kullanıcı Bilgileri:
    - Boy: {height} cm
    - Kilo: {weight} kg
    - Cinsiyet: {gender}

    Ürün Yorumları (kalıp ve beden ile ilgili bilgiler içerebilir):
    {json.dumps([r.get('text', '') for r in reviews[:20]], ensure_ascii=False)}

    Görevin:
    1. Yorumlardaki kalıp bilgilerini analiz et (dar kalıp, geniş kalıp, tam kalıp, bir beden büyük/küçük al gibi).
    2. Kullanıcının boy ve kilosuna göre en uygun bedeni öner.
    3. Eğer yorumlarda kalıp hakkında bilgi yoksa, genel beden tablosuna göre öneri yap.

    Aşağıdaki JSON formatında yanıt ver:
    {{
        "recommendation": "Detaylı beden önerisi: önerilen beden, neden o beden seçildiği ve yorumlardan elde edilen kalıp bilgisi (2-4 cümle)"
    }}
    Lütfen sadece eksiksiz, Türkçe ve geçerli JSON formatında yanıt dön. Başka bir açıklama ekleme.
    """
    result = await _call_ollama(prompt)
    if not result:
        return {"recommendation": "Beden önerilemedi. Lütfen tekrar deneyin."}
    return result


async def analyze_sellers(sellers: list) -> dict:
    prompt = f"""
    Sen akıllı bir alışveriş fiyat analisti yapay zeka asistanısın.
    TÜM YANITLARINI KUSURSUZ BİR TÜRKÇE İLE VERMELİSİN. Kesinlikle İngilizce veya başka bir dil kullanma.

    Aşağıdaki aynı ürünü satan satıcıları analiz et:
    {json.dumps(sellers, ensure_ascii=False)}

    Görevin:
    1. En ucuz satıcıyı bul.
    2. Satıcı puanlarını değerlendir.
    3. En ucuz ve en pahalı satıcı arasındaki fiyat farkını hesapla.
    4. Fiyat ve güvenilirlik dengesine göre hangi satıcıdan alınması gerektiğini öner.
    5. Her satıcı için bir tablo oluştur (isim, fiyat, puan, fiyat farkı).

    Aşağıdaki JSON formatında yanıt ver:
    {{
        "cheapest_seller": "En ucuz satıcının adı",
        "seller_rating": "En ucuz satıcının puanı",
        "price_difference": "En ucuz ve en pahalı satıcı arasındaki fark (TL cinsinden)",
        "recommendation": "Hangi satıcıdan alınmalı ve neden? (2-3 cümle)",
        "sellers_table": [
            {{"name": "Satıcı Adı", "price": 199.99, "rating": 9.5, "diff": "+0 TL (En ucuz)"}},
            {{"name": "Diğer Satıcı", "price": 219.99, "rating": 8.2, "diff": "+20 TL"}}
        ]
    }}
    Lütfen sadece eksiksiz, Türkçe ve geçerli JSON formatında yanıt dön. Başka bir açıklama ekleme.
    """
    result = await _call_ollama(prompt)
    if not result:
        return {
            "cheapest_seller": "-", "seller_rating": "-",
            "price_difference": "-", "recommendation": "Satıcı bilgisi analiz edilemedi.",
            "sellers_table": []
        }
    if "sellers_table" not in result:
        result["sellers_table"] = []
    return result


async def chat_with_bot(messages: list, product_context: dict) -> dict:
    description = product_context.get('description', '') or ''
    # Get last user message
    user_message = next((m.get("content") for m in reversed(messages) if m.get("role") == "user"), "")

    # Format chat history
    history = "\n".join([f"{m.get('role').capitalize()}: {m.get('content')}" for m in messages[:-1]])
    if history:
        history = f"\nÖnceki Konuşma Geçmişi:\n{history}\n"

    prompt = f"""
    Sen Trendyol'da alışveriş yapan kullanıcılara yardımcı olan profesyonel bir yapay zeka asistanısın.
    TÜM YANITLARINI KUSURSUZ BİR TÜRKÇE İLE VERMELİSİN. Kesinlikle İngilizce veya başka bir dil kullanma.

    Bağlamdaki Ürün Bilgileri:
    Ürün Adı: {product_context.get('title')}
    Açıklama: {description[:500]}
    Fiyat: {product_context.get('price')}
    Yorumlar Özeti: {json.dumps([r.get('text', '')[:100] for r in product_context.get('reviews', [])][:5], ensure_ascii=False)}
    {history}
    Kullanıcının Sorusu: {user_message}

    Kullanıcının bu ürün bağlamındaki sorusunu yanıtla. Samimi ama profesyonel ol. Kısa ve öz yanıtla.
    Aşağıdaki JSON formatında yanıt ver:
    {{
        "reply": "Yanıtın"
    }}
    Lütfen sadece eksiksiz, Türkçe ve geçerli JSON formatında yanıt dön. Başka bir açıklama ekleme.
    """

    result = await _call_ollama(prompt, retries=1)

    if not result or "reply" not in result:
        return {"reply": "Şu an bu soruya yanıt veremiyorum. Lütfen tekrar dener misiniz?"}

    return result
