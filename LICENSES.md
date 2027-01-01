# Third-Party Licences & Asset Attribution

This document tracks the licences of third-party libraries, fonts, icons, and media assets used in **CookBook App**.

## Backend Python Dependencies (`backend/requirements.txt`)
| Package | Licence | Usage |
|---|---|---|
| `fastapi` | MIT | Web API framework |
| `uvicorn` | BSD-3-Clause | ASGI server |
| `SQLAlchemy` | MIT | SQLite ORM |
| `python-multipart` | Apache-2.0 | File upload parsing |
| `google-genai` | Apache-2.0 | Gemini OCR SDK |
| `google-auth` | Apache-2.0 | Google Sign-In verification |
| `requests` | Apache-2.0 | HTTP client |
| `PyJWT` | MIT | JWT authentication tokens |
| `passlib` | BSD-3-Clause | Password hashing helper |
| `bcrypt` | Apache-2.0 | Password hashing |
| `python-dotenv` | BSD-3-Clause | Local `.env` loading |

## Frontend Fonts & Icons
- **Google Fonts — Heebo & Frank Ruhl Libre**: SIL Open Font License (OFL 1.1) — free for personal and commercial web use.
- **Google Material Symbols Outlined**: Apache License 2.0 — free for personal and commercial use.
- **DanaYad Handwritten Font (`frontend/assets/fonts/DanaYad.*`)**:
  - **Action item before paid/commercial distribution:** Verify the exact foundry licence for your copy of `DanaYad` (free/personal vs. commercial webfont embedding). Note that users can also toggle to pure `Heebo` via the built-in Accessibility Menu.

## Images & Category Covers
- **`frontend/assets/categories/*.svg`**: Generated locally via `frontend/generate_svgs.py` (original project code).
- **`frontend/assets/categories/*.jpeg` & `frontend/assets/*.png`**:
  - **Action item before commercial app-store launch:** Confirm every stock/AI-generated category photograph has commercial distribution rights (or replace any uncertain photo with verified CC0 / original photography).
