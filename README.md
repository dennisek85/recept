# Receptbibeln

En enkel receptapp för mobilen. Fota ett handskrivet recept, så läser Gemini av det och sorterar det i en kategori. Familjen delar recepten med varandra via en liten server på Vercel.

**Appen:** https://receptbibeln.vercel.app/ (den gamla adressen https://dennisek85.github.io/recept/ fungerar också och använder samma server)

## Så fungerar det

- **Fota recept:** fotot skickas till Gemini, som skriver av receptet: titel, ingredienser, steg, anteckningar, kategori och en ikon. Ord som inte går att läsa markeras med rött så att man kan rätta dem innan man sparar.
- **Kategorier skapas automatiskt** utifrån recepten. Gemini väljer i första hand en kategori som redan finns. Ikonen väljs ur ett 50-tal matikoner från [Lucide](https://lucide.dev) som ingår i appen.
- **Familjen delar recept:** den som är med i familjen ser allas recept ("från Birgitta"). Bara den som har lagt in ett recept kan ändra eller ta bort det. Kategorier kan alla byta namn på.
- **Sparas på servern och i telefonen:** servern (Vercel Blob) är den riktiga kopian, telefonen har en kopia för fart och för att fungera utan nät. Ändringar utan nät skickas av sig själva senare.
- **Ingen nyckel i telefonerna:** fotot skickas via servern till Gemini, med serverns nyckel.
- **Utan familj** fungerar appen som förut: allt bara i telefonen och en egen Gemini-nyckel.
- **Bocka av ingredienser:** i ett recept kan man svepa eller trycka på en ingrediens när den är använd. Den stryks över (tas inte bort) och appen minns det i 12 timmar. "Visa alla igen" återställer listan.
- **Skärmen hålls tänd** när ett recept är öppet (iOS 18.4 och senare, Chrome på Android).
- **Säkerhetskopia:** under Inställningar kan man spara en fil med alla recept och foton, till exempel i Filer eller iCloud Drive, och läsa in den igen.

## Sätta upp servern på Vercel (en gång)

1. **Projekt:** på vercel.com, välj *Add New → Project*, importera GitHub-repot `dennisek85/recept`. Döp projektet till `receptbibeln` (då blir adressen `receptbibeln.vercel.app`). Framework: *Other*. Tryck *Deploy*.
2. **Lagring:** i projektet, fliken *Storage → Create → Blob*. Välj *Private* om det går att välja. Koppla den till projektet (alla miljöer). Då läggs `BLOB_READ_WRITE_TOKEN` in automatiskt.
3. **Inställningar:** *Settings → Environment Variables*, lägg till:
   - `GEMINI_API_KEY` – nyckeln från Google AI Studio.
   - `INVITE_CODE` – familjens inbjudningskod, t.ex. tre ord ihop: `kanelbulle-sommar-47`. Den står i inbjudningslänken och kan skrivas in för hand. Stora/små bokstäver spelar ingen roll.
   - `APP_SECRET` – lång slumpmässig text som ingen behöver se (t.ex. `openssl rand -hex 32`). Byts den måste alla gå med igen.
4. **Driftsätt igen:** *Deployments → … → Redeploy*, så att inställningarna börjar gälla.
5. **Kontrollera:** öppna https://receptbibeln.vercel.app/api/status. Där ska det stå `"ok": true`.

Får projektet en annan adress än `receptbibeln.vercel.app`: ändra `HOSTED_SERVER` överst i `app.js` (används av appen på GitHub Pages).

### Bjuda in

- **Länk:** `https://receptbibeln.vercel.app/#bjud=INBJUDNINGSKODEN`. Öppna i Safari, skriv namnet, tryck *Gå med*, och lägg sedan till på hemskärmen. Den som är med kan själv bjuda in fler under *Inställningar → Bjud in någon*.
- **Kod:** om appen redan ligger på hemskärmen (t.ex. med recept i), öppnar en länk Safari i stället för appen. Gå då till *Inställningar → Jag har en inbjudningskod* i appen och skriv koden. Recept som redan finns i telefonen skickas till familjen.
- Går man med igen med samma namn (t.ex. på en ny telefon) blir man samma person och kan ändra sina recept.
- Alla med koden kan gå med. Byt `INVITE_CODE` om den har kommit fel; de som redan är med påverkas inte.

## Installera på en iPhone

1. Öppna inbjudningslänken (eller https://receptbibeln.vercel.app/) i **Safari**.
2. Tryck på **Dela** (fyrkanten med en pil) och välj **Lägg till på hemskärmen**.
3. Öppna appen från hemskärmen. Använd den alltid därifrån, eftersom recept som bara ligger i vanliga Safari kan rensas av iOS.

## Gemini-nyckel i telefonen (bara utan familj)

Med familj ligger nyckeln på servern (`GEMINI_API_KEY`). Utan familj behöver appen en egen gratis API-nyckel från [Google AI Studio](https://aistudio.google.com/apikey).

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
| `app.js` | All logik: skärmar, lagring, synk med familjen, Gemini, säkerhetskopia |
| `icons.js` | Ikoner från Lucide (kategorier och knappar) |
| `sw.js` | Service worker, gör att appen startar utan nät |
| `manifest.webmanifest`, `img/` | Hemskärmsikon och appnamn |
| `fonts/` | Typsnittet Atkinson Hyperlegible |
| `api/` | Serverfunktioner på Vercel: `join`, `sync`, `recipe`, `category`, `photo`, `gemini`, `status` |
| `server/lib.js` | Gemensam serverkod: inloggning med signerade medlemsnycklar, lagring i Vercel Blob |
| `dev/server.js` | Lokal testserver (`npm run dev`), sparar i en mapp i stället för Vercel Blob |

## Uppdatera appen

1. Ändra filerna och pusha till `main`. Vercel och GitHub Pages publicerar automatiskt.
2. Höj `CACHE` i `sw.js` (t.ex. `receptbibeln-v2`) så att telefonen hämtar de nya filerna.
3. Telefonen får uppdateringen andra gången appen öppnas med nät.

Recepten påverkas inte av uppdateringar.

### Köra lokalt

```
npm install
LOCAL_STORE_DIR=.local-data INVITE_CODE=test APP_SECRET=test GEMINI_API_KEY=… npm run dev
```

Öppna sedan http://localhost:8765/#bjud=test.

## Licenser

- Ikoner: [Lucide](https://lucide.dev), ISC-licens (se `licenses/lucide-LICENSE.txt`)
- Typsnitt: Atkinson Hyperlegible, SIL Open Font License 1.1 (se `licenses/atkinson-hyperlegible-OFL.txt`)
