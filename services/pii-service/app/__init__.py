"""Voreinstellungen für die lokalen PII-Prüfungen."""

import os

# Presidio lädt tldextract schon beim Import. Die mitgelieferte Domainliste
# genügt auch beim ersten Aufruf mit leerem Cache und ohne Internetzugang.
os.environ.setdefault("TLDEXTRACT_PUBLIC_SUFFIX_LIST_URLS", "")
