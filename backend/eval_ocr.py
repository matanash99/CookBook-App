"""Repeatable OCR normalization and optional live Gemini evaluation harness.

Usage:
    python backend/eval_ocr.py            # Fast offline normalization & injection-safety evals
    python backend/eval_ocr.py --live     # Also runs live Gemini OCR on frontend/assets/recipe_example.jpg
"""
import argparse
import os
import sys

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from ocr_service import (  # noqa: E402
    ALLOWED_CATEGORIES,
    MAX_SCANNED_INGREDIENTS,
    MAX_SCANNED_INSTRUCTIONS,
    normalize_scanned_recipe,
    process_recipe_image,
)


def run_offline_evals():
    # 1. Valid response with hyphenated category and whitespace
    res1 = normalize_scanned_recipe(
        {
            "title": '  "עוגת   תפוזים"  ',
            "category": "עוגות-ועוגיות",
            "ingredients": [
                {"item": " קמח ", "weight_or_quantity": " 2 כוסות "},
                {"item": "", "weight_or_quantity": ""},
            ],
            "instructions": ["  לערבב היטב  ", "   ", "לאפות 40 דקות"],
        }
    )
    assert res1["title"] == "עוגת תפוזים", res1
    assert res1["category"] == "עוגות ועוגיות", res1
    assert len(res1["ingredients"]) == 1 and res1["ingredients"][0]["item"] == "קמח"
    assert res1["instructions"] == ["לערבב היטב", "לאפות 40 דקות"]
    print("[PASS] Eval 1: Standard recipe cleanup & category hyphen normalization")

    # 2. List-wrapped payload, unknown category fallback & HTML/control-char stripping (XSS/injection guard)
    res2 = normalize_scanned_recipe(
        [
            {
                "title": "<script>alert(1)</script>מרק עדשים\x00",
                "category": "קטגוריה מומצאת",
                "ingredients": [{"item": "<b>עדשים</b>", "weight_or_quantity": "1 כוס\n"}],
                "instructions": ["לבשל <img src=x> שעה"],
            }
        ]
    )
    assert "<" not in res2["title"] and ">" not in res2["title"], res2
    assert res2["category"] == "שונות", res2
    assert "<" not in res2["ingredients"][0]["item"]
    assert "<" not in res2["instructions"][0]
    print("[PASS] Eval 2: List unwrapping, fallback category & tag/control-char sanitization")

    # 3. Overflow caps on excessive LLM output
    res3 = normalize_scanned_recipe(
        {
            "title": "א" * 300,
            "category": "מרקים",
            "ingredients": [{"item": f"מצרך {i}", "weight_or_quantity": "1"} for i in range(150)],
            "instructions": [f"שלב {i}" for i in range(120)],
        }
    )
    assert len(res3["title"]) <= 120
    assert len(res3["ingredients"]) == MAX_SCANNED_INGREDIENTS
    assert len(res3["instructions"]) == MAX_SCANNED_INSTRUCTIONS
    print("[PASS] Eval 3: Title, ingredient count & instruction count caps enforced")

    # 4. Graceful handling of unexpected / empty types
    res4 = normalize_scanned_recipe("not a dict")
    assert res4 == {"title": "", "category": "שונות", "ingredients": [], "instructions": []}
    print("[PASS] Eval 4: Malformed JSON structure handled safely")


def run_live_eval():
    sample_path = os.path.join(BACKEND_DIR, "..", "frontend", "assets", "recipe_example.jpg")
    if not os.path.exists(sample_path):
        raise FileNotFoundError(f"Sample recipe image not found at {sample_path}")

    with open(sample_path, "rb") as f:
        image_bytes = f.read()

    result = process_recipe_image(image_bytes)
    assert isinstance(result["title"], str) and len(result["title"]) >= 2, result
    assert result["category"] in ALLOWED_CATEGORIES, result
    assert len(result["ingredients"]) >= 1, result
    assert len(result["instructions"]) >= 1, result
    print(
        f"[PASS] Live Gemini OCR eval: title='{result['title']}', "
        f"category='{result['category']}', "
        f"{len(result['ingredients'])} ingredients, {len(result['instructions'])} steps"
    )


def main():
    parser = argparse.ArgumentParser(description="Run CookBook OCR prompt/normalization evals.")
    parser.add_argument("--live", action="store_true", help="Also call live Gemini API on recipe_example.jpg")
    args = parser.parse_args()

    run_offline_evals()
    if args.live:
        run_live_eval()
    print("\nALL OCR EVALS PASSED!")


if __name__ == "__main__":
    main()
