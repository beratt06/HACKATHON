from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import models
import ai_service
import logging
import os

# Configure logging
logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

app = FastAPI(title="Trendyol AI Assistant API")

allowed_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "http://localhost:8000,http://127.0.0.1:8000").split(",")
    if origin.strip()
]
allowed_origin_regex = os.getenv(
    "ALLOWED_ORIGIN_REGEX",
    r"^(https?://([a-z0-9-]+\.)?trendyol\.com|chrome-extension://[a-z]+|http://(localhost|127\.0\.0\.1):8000)$"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=allowed_origin_regex,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def to_dict(model):
    if hasattr(model, "model_dump"):
        return model.model_dump()
    return model.dict()


@app.exception_handler(Exception)
async def global_exception_handler(request, exc):
    logger.error(f"Unhandled exception: {exc}")
    return JSONResponse(
        status_code=500,
        content={"detail": "Sunucu hatası oluştu. Lütfen tekrar deneyin."}
    )


@app.post("/analyze", response_model=models.AnalyzeResponse)
async def api_analyze_product(data: models.ProductData):
    logger.info(f"Received request for product analysis: {data.title[:50]}")
    try:
        result = await ai_service.analyze_product(to_dict(data))
        return models.AnalyzeResponse(**result)
    except Exception as e:
        logger.error(f"Error in product analysis: {e}")
        raise HTTPException(status_code=500, detail="Ürün analizi sırasında hata oluştu.")


@app.post("/size-recommendation", response_model=models.SizeResponse)
async def api_size_recommendation(data: models.SizeRequest):
    logger.info(f"Received request for size recommendation: {data.height}cm, {data.weight}kg")
    try:
        result = await ai_service.recommend_size(
            data.height, data.weight,
            [to_dict(r) for r in data.reviews],
            data.gender or "unisex"
        )
        return models.SizeResponse(**result)
    except Exception as e:
        logger.error(f"Error in size recommendation: {e}")
        raise HTTPException(status_code=500, detail="Beden önerisi sırasında hata oluştu.")


@app.post("/sellers", response_model=models.SellerAnalysisResponse)
async def api_analyze_sellers(sellers: list[models.Seller]):
    logger.info(f"Received request for seller analysis: {len(sellers)} sellers")
    try:
        result = await ai_service.analyze_sellers([to_dict(s) for s in sellers])
        return models.SellerAnalysisResponse(**result)
    except Exception as e:
        logger.error(f"Error in seller analysis: {e}")
        raise HTTPException(status_code=500, detail="Satıcı analizi sırasında hata oluştu.")


@app.post("/chat", response_model=models.ChatResponse)
async def api_chat(data: models.ChatRequest):
    logger.info("Received request for chat.")
    try:
        result = await ai_service.chat_with_bot(
            messages=[to_dict(m) for m in data.messages],
            product_context=to_dict(data.product_context)
        )
        return models.ChatResponse(**result)
    except Exception as e:
        logger.error(f"Error in chat: {e}")
        raise HTTPException(status_code=500, detail="Sohbet sırasında hata oluştu.")


@app.get("/")
def read_root():
    return {"status": "ok", "message": "Trendyol AI Assistant Backend is running."}


@app.get("/health")
def health_check():
    return {"status": "ok"}
