# Receptbibeln

En enkel receptapp för mobilen. Fota ett handskrivet recept, så läser Gemini av det och sorterar det i en kategori. Allt sparas i telefonen.

**Appen:** https://dennisek85.github.io/recept/

## Så fungerar det

- **Fota recept:** fotot skickas till Gemini, som skriver av receptet: titel, ingredienser, steg, anteckningar, kategori och en ikon. Ord som inte går att läsa markeras med rött så att man kan rätta dem innan man sparar.
- **Kategorier skapas automatiskt** utifrån recepten. Gemini väljer i första hand en kategori som redan finns. Ikonen väljs ur ett 50-tal matikoner från [Lucide](https://lucide.dev) som ingår i appen.
- **Allt sparas i telefonen** (IndexedDB): recept, foton och inställningar. Ingen server och inget konto behövs.
- **Fungerar utan nät**, utom själva tolkningen av fotot.
- **Bocka av ingredienser:** i ett recept kan man svepa eller trycka på en ingrediens när den är använd. Den stryks över (tas inte bort) och appen minns det i 12 timmar. "Visa alla igen" återställer listan.
- **Skärmen hålls tänd** när ett recept är öppet (iOS 18.4 och senare, Chrome på Android).
- **Säkerhetskopia:** under Inställningar kan man spara en fil med alla recept och foton, till exempel i Filer eller iCloud Drive, och läsa in den igen.

## Installera på en iPhone

1. Öppna https://dennisek85.github.io/recept/ i **Safari**.
2. Tryck på **Dela** (fyrkanten med en pil) och välj **Lägg till på hemskärmen**.
3. Öppna appen från hemskärmen. Använd den alltid därifrån, eftersom recept som bara ligger i vanliga Safari kan rensas av iOS.

## Lägga in Gemini-nyckeln

Appen behöver en gratis API-nyckel från [Google AI Studio](https://aistudio.google.com/apikey).

Det enklaste är att skicka en **inställningslänk** till telefonen och öppna den i Safari:

```
https://dennisek85.github.io/recept/#nyckel=DIN_NYCKEL
```

Nyckeln står efter `#` och skickas därför aldrig till webbservern. Den sparas bara i telefonen. Man kan också klistra in den under **Inställningar → Nyckel till Gemini**.

> Lägg aldrig nyckeln i koden eller i det här repot.

I Googles gratisnivå får Google använda det som skickas för att förbättra sina tjänster. Begränsa gärna nyckeln till appens adress i Google Cloud Console (API-nycklar → Webbplatsbegränsningar → `https://dennisek85.github.io/*`).

## Modeller

Appen använder `gemini-flash-latest`. Om den inte har svarat inom 30 sekunder, är överbelastad eller har slut på dagens kvot, används automatiskt den snabbare `gemini-flash-lite-latest`. Om en modell tas bort väljer appen själv en annan Flash-modell som finns.

## Filer

| Fil | Innehåll |
|---|---|
| `index.html` | Sidans skal |
| `style.css` | Utseende: stor text, stora knappar |
| `app.js` | All logik: skärmar, lagring, Gemini, säkerhetskopia |
| `icons.js` | Ikoner från Lucide (kategorier och knappar) |
| `sw.js` | Service worker, gör att appen startar utan nät |
| `manifest.webmanifest`, `img/` | Hemskärmsikon och appnamn |
| `fonts/` | Typsnittet Atkinson Hyperlegible |

## Uppdatera appen

1. Ändra filerna och pusha till `main`. GitHub Pages publicerar automatiskt.
2. Höj `CACHE` i `sw.js` (t.ex. `receptbibeln-v2`) så att telefonen hämtar de nya filerna.
3. Telefonen får uppdateringen andra gången appen öppnas med nät.

Recepten påverkas inte av uppdateringar.

## Licenser

- Ikoner: [Lucide](https://lucide.dev), ISC-licens (se `licenses/lucide-LICENSE.txt`)
- Typsnitt: Atkinson Hyperlegible, SIL Open Font License 1.1 (se `licenses/atkinson-hyperlegible-OFL.txt`)
