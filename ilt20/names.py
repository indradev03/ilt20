"""Player-name standardisation.

The Seasons 1-4 CSV (Cricsheet names) and the ILT20 live feeds use different display
conventions (e.g. "K Perera" vs "Kusal Perera", "Harmeet Singh (2)").
All downstream code works on a canonical key produced here.
"""
import re
import unicodedata

# Manual aliases discovered during data exploration. Keys are canonical names
# (upper-cased, punctuation-free); values are alternate spellings seen in
# either dataset. Extend as new mismatches surface.
ALIASES = {
    "HARMEET SINGH": ["HARMEET SINGH (2)", "HARMEET"],
    "KUSAL MENDIS": ["BKG MENDIS"],
    "KUSAL PERERA": ["K PERERA", "MDKJ PERERA"],
    "KIERON POLLARD": ["K POLLARD", "KA POLLARD"],
    "RASHID KHAN": ["R KHAN"],
    "MUSA GHARAIBEH": ["M GHARAIBEH"],
    "MUHAMMAD WASEEM": ["M WASEEM", "MUHAMMAD WASEEM (2)"],
    "FAZALHAQ FAROOQI": ["F FAROOQI"],
    "AZAM KHAN": ["A KHAN"],
    "DANE SHAMPOO": [],
    "ANDRIES GOUS": ["A GOUS", "GOUS", "AGS GOUS"],
    "JOSH LITTLE": ["J LITTLE"],
    "CULLEN YOUNG": ["C YOUNG"],
    "CHRIS JORDAN": ["C JORDAN", "CJ JORDAN"],
    "TOM COALESSE": ["T COALESSE"],
    "LAMAR OODEDA": [],
    "SAM CURRAN": ["S CURRAN"],
    "MARK ADERINSE": [],
    "NICHOLAS POORAN": ["N POORAN", "NICHOLAS POORAN"],
    "SHIMRON HETMYER": ["S HETMYER", "HETMYER", "SO HETMYER"],
    "RILEY MEREDITH": ["R MEREDITH"],
    "MATTHEW WADE": ["M WADE"],
    "FAKHAR ZAMAN": ["FAKHAR", "F ZAMAN"],
    # --- Season-5 squad full names -> historical initials-style names ---
    "ADIL RASHID": ["AU RASHID"],
    "ALLAH GHAZANFAR": ["AM GHAZANFAR"],
    "DASUN SHANAKA": ["MD SHANAKA", "D SHANAKA"],
    "DAVID PAYNE": ["DA PAYNE"],
    "JONNY BAIRSTOW": ["JM BAIRSTOW"],
    "KHUZAIMA BIN TANVEER": ["KHUZAIMA TANVEER", "KHUZAIMA TANVIR"],
    "LIZAAD WILLIAMS": ["SC WILLIAMS"],
    "LORCAN TUCKER": ["L TUCKER"],
    "MICHAEL PEPPER": ["MS PEPPER"],
    "PHIL SALT": ["PD SALT"],
    "RICHARD GLEESON": ["RJ GLEESON"],
    "ROVMAN POWELL": ["R POWELL"],
    "TANISH SURI": ["T SURI"],
    "TOM BANTON": ["T BANTON"],
    "TOM CURRAN": ["TK CURRAN", "THOMAS CURRAN"],
    "TOM KOHLER CADMORE": ["T KOHLER CADMORE"],
    "TOM MOORES": ["TJ MOORES"],
    "TYMAL MILLS": ["TS MILLS"],
    "VRITIYA ARAVIND": ["VRIITYA ARAVIND", "V ARAVIND"],
    "ALI AAMER NASEER": ["ALI NASEER"],
    "MARCUS STOINIS": ["M STOINIS", "MP STOINIS"],
    "LUKE WOOD": ["L WOOD"],
    "MUSTAFIZUR RAHMAN": ["MUSTAFIZUR", "M RAHMAN"],
    "BEN STOKES": ["B STOKES"],
    "JOFRA ARCHER": ["J ARCHER"],
    "SHADEEN AFRIDI": [],
    "BRAYDON MCLAUGHLIN": [],
    "OTHNIEL WASHINGTON": [],
    "ZAHEER KHAN": [],
    "THOMAS DYSON": [],
    "WILLLIAM FARRAND": [],
    # --- Season-5 feed names -> S1-4 Cricsheet initials (audit 2026-12-10;
    #     matched on surname + given name/initials + franchise history) ---
    "ADAM MILNE": ["AF MILNE"],
    "AKEAL HOSEIN": ["AJ HOSEIN"],
    "ALISHAN SHARAFU": ["A SHARAFU"],
    "ALZARRI JOSEPH": ["AS JOSEPH"],
    "ANDRE FLETCHER": ["ADS FLETCHER"],
    "ANDRE RUSSELL": ["AD RUSSELL"],
    "BRANDON MCMULLEN": ["BJ MCMULLEN"],
    "COLIN MUNRO": ["C MUNRO"],
    "CRAIG OVERTON": ["C OVERTON"],
    "DAVID WIESE": ["D WIESE"],
    "DHRUV PARASHAR": ["D PARASHAR"],
    "DUSHMANTHA CHAMEERA": ["PVD CHAMEERA"],
    "FINN ALLEN": ["FA ALLEN"],
    "HASAN NAWAZ": ["HASSAN NAWAZ"],
    "JAMES REW": ["JEK REW"],
    "JAMES VINCE": ["JM VINCE"],
    "JASON HOLDER": ["JO HOLDER"],
    "JOE CLARKE": ["JM CLARKE"],
    "JORDAN THOMPSON": ["JA THOMPSON"],
    "KYLE MAYERS": ["KR MAYERS"],
    "LIAM LIVINGSTONE": ["LS LIVINGSTONE"],
    "MARK ADAIR": ["MR ADAIR"],
    "MAX HOLDEN": ["MDE HOLDEN"],
    "MOEEN ALI": ["MM ALI"],
    "PAUL WALTER": ["PI WALTER"],
    "ROMARIO SHEPHERD": ["R SHEPHERD"],
    "SAGAR KALYAN": ["S KALYAN"],
    "SAM BILLINGS": ["SW BILLINGS"],
    "SANJAY KRISHNAMURTHI": ["SP KRISHNAMURTHI"],
    "SANJAY PAHAL": ["S PAHAL"],
    "SHERFANE RUTHERFORD": ["SE RUTHERFORD"],
    "SUNIL NARINE": ["SP NARINE"],
    "TIM SEIFERT": ["TL SEIFERT"],
    # spelling variants between the squad feed and the scorecard feed
    "ABDULLAH TARAKHIL": ["ABDULLAH TARAKHAIL"],
}

def _clean(name):
    if name is None:
        return ""
    n = unicodedata.normalize("NFKD", str(name))
    n = "".join(c for c in n if not unicodedata.combining(c))
    n = n.upper()
    n = re.sub(r"\(\d+\)", "", n)          # "NAME (2)" duplicate markers
    n = re.sub(r"[^A-Z0-9 ]+", " ", n)     # punctuation
    n = re.sub(r"\s+", " ", n).strip()
    return n


# Reverse lookup: every alias -> canonical key.
def _build_reverse():
    rev = {}
    for canon, alts in ALIASES.items():
        for a in [canon] + alts:
            rev[_clean(a)] = canon
    return rev


_REVERSE = _build_reverse()


# Team and venue canonicalisation. The franchise was renamed during the
# dataset's coverage ("Sharjah Warriors" -> "Sharjah Warriorz") and the
# Abu Dhabi venue changed names ("Sheikh Zayed Stadium" ->
# "Zayed Cricket Stadium"). Canonical forms match the Season 5 feeds.
TEAM_ALIASES = {
    "SHARJAH WARRIORS": "Sharjah Warriorz",
    "SHARJAH WARRIORZ": "Sharjah Warriorz",
}

VENUE_ALIASES = {
    "SHEIKH ZAYED STADIUM ABU DHABI": "Zayed Cricket Stadium, Abu Dhabi",
    "ZAYED CRICKET STADIUM ABU DHABI": "Zayed Cricket Stadium, Abu Dhabi",
    "DUBAI INTERNATIONAL CRICKET STADIUM": "Dubai International Cricket Stadium",
    "DUBAI INTERNATIONAL CRICKET STADIUM DUBAI": "Dubai International Cricket Stadium",
    "SHARJAH CRICKET STADIUM": "Sharjah Cricket Stadium",
    "SHARJAH CRICKET STADIUM SHARJAH": "Sharjah Cricket Stadium",
}


def canon_team(name):
    if name is None:
        return name
    key = _clean(str(name))
    return TEAM_ALIASES.get(key, str(name).strip())


def canon_venue(name):
    if name is None:
        return name
    key = _clean(str(name))
    return VENUE_ALIASES.get(key, str(name).strip())


def canon_key(name):
    """Return the canonical player key for a display name."""
    c = _clean(name)
    if not c:
        return ""
    return _REVERSE.get(c, c)


def canon_display(name, fallback_id=None):
    """Return a readable canonical display name."""
    k = canon_key(name)
    return k.title() if k else (fallback_id or "Unknown")
