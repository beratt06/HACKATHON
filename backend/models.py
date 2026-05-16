from pydantic import BaseModel, Field
from typing import List, Optional

class Review(BaseModel):
    text: str
    rating: Optional[str] = None
    date: Optional[str] = None

class Seller(BaseModel):
    name: str
    price: float
    rating: Optional[float] = None

class ProductData(BaseModel):
    title: str = "Bilinmeyen Ürün"
    description: Optional[str] = ""
    price: str = "Stokta yok"
    reviews: List[Review] = Field(default_factory=list)
    sellers: List[Seller] = Field(default_factory=list)

class FakeReviewDetails(BaseModel):
    probability: str = "Bilinmiyor"
    repeated_reviews: str = "Bilinmiyor"
    short_reviews: str = "Bilinmiyor"

class AnalyzeResponse(BaseModel):
    summary: str = "Özet bulunamadı."
    most_praised: str = "-"
    most_complained: str = "-"
    positive_ratio: str = "-"
    pros: List[str] = Field(default_factory=list)
    cons: List[str] = Field(default_factory=list)
    score: str = "0/10"
    score_explanation: str = "-"
    fake_review_warning: str = "-"
    fake_review_details: Optional[FakeReviewDetails] = None
    buy_recommendation: str = "Değerlendirme sonucunda net bir öneri yapılamıyor."

class SizeRequest(BaseModel):
    height: str
    weight: str
    gender: Optional[str] = "unisex"
    reviews: List[Review] = Field(default_factory=list)

class SizeResponse(BaseModel):
    recommendation: str = "Öneri bulunamadı."

class SellerAnalysisResponse(BaseModel):
    cheapest_seller: str = "-"
    seller_rating: str = "-"
    price_difference: str = "-"
    recommendation: str = "-"
    sellers_table: Optional[List[dict]] = Field(default_factory=list)

class ChatMessage(BaseModel):
    role: str
    content: str

class ChatRequest(BaseModel):
    messages: List[ChatMessage]
    product_context: ProductData

class ChatResponse(BaseModel):
    reply: str = "Yanıt oluşturulamadı."
