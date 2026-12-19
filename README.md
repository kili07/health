# Tagesform

Erholung, Belastung und Schlaf an einem Ort, aus Garmin und Wahoo zusammengeführt. Reines HTML, CSS und JavaScript, ohne
Build und ohne Bibliothek. Die App lässt sich installieren und startet offline.

Alle Werte sind eigene Näherungen. Sie bilden keine Werte eines anderen Anbieters nach und sind keine medizinischen
Angaben. Tippe auf einen Wert, dann siehst du seine Rechnung mit allen Eingangswerten.

## Was sie kann

**Heute**
- Erholung von 0 bis 100 %: HRV, Ruhepuls und Schlaf der Nacht, verglichen mit deinen eigenen 30 Tagen davor.
- Belastung von 0 bis 21: Puls über Zeit, aus Aktivitäten und Alltag.
- Schlaf in Prozent vom Bedarf. Der Bedarf steigt nach harten Tagen und nach kurzen Nächten.
- Tagesziel: ein Bereich für die Belastung, abgeleitet aus der Erholung.
- Die Pfeile neben dem großen Ring blättern Tag für Tag zurück.

**Verlauf:** Erholung, Belastung, Schlaf, HRV und Ruhepuls über 7, 30 oder 90 Tage, jeweils mit dem Zeitraum davor
verglichen. Dazu die Belastung eines Tages gegen die Erholung am nächsten.

**Aktivitäten:** eine Liste aus allen Quellen. Hast du mit Uhr und Radcomputer gleichzeitig aufgezeichnet, steht dort eine
Aktivität, und ihre Belastung zählt einmal. Das Detail zeigt Puls- und Leistungskurve, Zeit in Zonen, NP, TSS und die
Werte beider Quellen nebeneinander.

## Woher die Daten kommen

| Quelle | Weg | Liefert |
|---|---|---|
| Garmin | Personal API über einen eigenen Cloudflare Worker | Schlaf, HRV, Ruhepuls, Puls über den Tag, Aktivitäten |
| Wahoo | Cloud API, direkt aus dem Browser | Trainings mit Leistung |
| Dateien | FIT und ZIP vom Gerät | einzelne Aktivitäten |

Die App gleicht beim Öffnen ab, wenn der letzte Abgleich über eine Stunde her ist. Der Knopf oben rechts startet den
Abgleich von Hand, ein zweiter Tipp hält ihn an. Abgebrochenes setzt der nächste Abgleich fort.

**Die ersten Tage**
- Erholung erscheint ab 7 gemessenen Nächten. Der erste Abgleich holt vier Wochen, meistens steht der Wert also sofort da.
- Den Puls über den Tag liefert Garmin nur einzeln, deshalb holt jeder Abgleich höchstens 8 Tage. Bis dahin steht an
  älteren Tagen „nur Aktivitäten“.
- Wahoo erlaubt 25 Anfragen in 5 Minuten. Der erste Import pausiert dann und nennt die Uhrzeit, zu der er weitermacht.

## Dateien importieren

Einstellungen, „Dateien importieren“. Mehrere FIT- und ZIP-Dateien auf einmal sind möglich, auch ZIPs in ZIPs. Eine Datei,
die schon da ist, wird erkannt. Bei einem sehr großen Garmin-Export nimm die ZIP-Dateien darin einzeln.

## Speicher und Backup

- Alles liegt auf dem Gerät, im Speicher des Browsers. „Browserdaten löschen“ entfernt es ohne Vorwarnung.
- Das Backup enthält Tageswerte, Aktivitäten und Einstellungen. Schlüssel und Anmeldungen enthält es nie.
- Die Kurven stehen nicht im Backup. Garmin und Wahoo liefern sie neu, importierte Dateien importierst du noch einmal.
- Den Standort aus den FIT-Dateien liest die App nicht.

## Lizenzen

Schriften Jost und Public Sans (SIL Open Font License), Icons Lucide (ISC). Texte in `licenses/`.
