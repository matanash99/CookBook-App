import json
import os
import time

from fastapi import HTTPException
from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv(override=True)
new_api_key = os.getenv("GEMINI_API_KEY")

print(f"DEBUG: I am forcing the client to use the key starting with: {str(new_api_key)[:10]}...")

client = genai.Client(api_key=new_api_key)

def process_recipe_image(image_bytes: bytes) -> dict:
    image_part = types.Part.from_bytes(
        data=image_bytes,
        mime_type="image/jpeg"
    )

    prompt = """
    Extract this Hebrew recipe into JSON.
    Format exactly: {"ingredients": [{"item": "str", "weight_or_quantity": "str"}], "instructions": ["str", "str"]}.
    Do not add markdown formatting or explanations. Output Hebrew text only.
    """

    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        temperature=0.1
    )

    attempts = [
        ("gemini-3.5-flash-lite", 1.5),
        ("gemini-3.5-flash-lite", 2.0),
        ("gemini-2.5-flash", 0),
    ]

    last_error_msg = ""

    for idx, (model_name, retry_delay) in enumerate(attempts):
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=[image_part, prompt],
                config=config
            )
            return json.loads(response.text)
        except Exception as e:
            error_msg = str(e)
            print(f"SCAN ATTEMPT {idx + 1}/{len(attempts)} ({model_name}) ERROR: {error_msg}")

            is_overload = (
                "502" in error_msg
                or "503" in error_msg
                or "UNAVAILABLE" in error_msg.upper()
            )

            # Don't overwrite a real 503 error if the fallback model happens to return 404
            if not (idx == len(attempts) - 1 and "404" in error_msg and last_error_msg):
                last_error_msg = error_msg

            if is_overload and idx < len(attempts) - 1:
                if retry_delay > 0:
                    time.sleep(retry_delay)
                continue
            break

    print(f"CRITICAL SCAN ERROR: {last_error_msg}")

    # If the error is about the Google limit (429)
    if "429" in last_error_msg or "quota" in last_error_msg.lower():
        raise HTTPException(
            status_code=429,
            detail="עומס רגעי בשירות הסריקה או הגעה למכסת הבטיחות. נסה שוב בעוד מספר שניות."
        )

    # Return 503 (NOT 502, because Cloudflare hijacks 502 responses with its HTML Bad Gateway page)
    if "502" in last_error_msg or "503" in last_error_msg or "UNAVAILABLE" in last_error_msg.upper():
        raise HTTPException(
            status_code=503,
            detail="השרתים של גוגל עמוסים כרגע. אנא המתן 30 שניות ונסה שוב."
        )

    # If it's any other error
    raise HTTPException(status_code=500, detail="שגיאה בסריקת המתכון. אנא נסה שוב.")