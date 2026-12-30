# sio2-ranking

Minimalistyczne rozszerzenie do przeglądarki (Manifest V3) dla platformy **SIO2 / OIOIOI**, które pomaga wybrać najbardziej opłacalne zadania do dobicia na podstawie rankingu.

## Jak działa

Nad tabelą rankingu pojawia się jeden checkbox: **opłacalność dobicia**.

Gdy jest włączony:

- dla każdego zadania pobiera wyniki ze wszystkich stron rankingu i liczy wartość:

  $$\text{zysk} = \sum_{u \neq \text{ja}} \max(0,\ \text{wynik}_u - \text{mój wynik})$$

- sortuje zadania malejąco według tej wartości i wyświetla ją w wierszu `zysk` pod nagłówkami kolumn (wraz ze skrótem rundy przy kodzie zadania i podpowiedzią po najechaniu myszką),
- ukrywa zadania, z których masz już `100` pkt (wyniki pobierane są ze strony `/c/<konkurs>/p/` oraz z twojego wiersza w rankingu),
- delikatnie podświetla Twój wiersz w nowym rankingu Staszica.

Gdy checkbox jest wyłączony, ranking pozostaje w oryginalnym układzie. Stan przełącznika zapisuje się lokalnie w przeglądarce (`storage`).

## Obsługiwane platformy

- `sio2.staszic.waw.pl` (`/c/*/r/*`, `/c/*/ranking/*`)
- `sio2.mimuw.edu.pl` (`/c/*/r/*`, `/c/*/ranking/*`)
- `szkopul.edu.pl` (`/c/*/r/*`, `/c/*/ranking/*`)

Obsługiwany jest zarówno nowy widok rankingu XIV LO Staszic (`table.staszic-ranking`), jak i klasyczny widok OIOIOI (`table.table-ranking`).

## Instalacja

### Chrome / Edge / Brave

1. Pobierz lub sklonuj to repozytorium.
2. Otwórz `chrome://extensions` i włącz **Tryb programisty**.
3. Kliknij **Załaduj rozpakowane** i wskaż katalog repozytorium.
4. Odśwież stronę rankingu SIO2.

### Firefox

**Tymczasowo (do zamknięcia przeglądarki):**

1. Otwórz `about:debugging` → **This Firefox**.
2. Kliknij **Load Temporary Add-on…** i wskaż plik `manifest.json`.

**Na stałe (przez bezpłatne podpisanie niepubliczne na AMO):**

Dodaj do `manifest.json` sekcję:

```json
"browser_specific_settings": {
  "gecko": {
    "id": "sio2-ranking@example.local",
    "data_collection_permissions": {
      "required": ["none"]
    },
    "strict_min_version": "140.0"
  }
}
```

Spakuj zawartość katalogu do archiwum `.zip` (tak aby `manifest.json` był w jego głównym katalogu), prześlij na `addons.mozilla.org/developers` jako dystrybucję **On your own**, pobierz podpisany plik `.xpi` i zainstaluj go w przeglądarce.

## Prywatność i uprawnienia

Rozszerzenie wymaga wyłącznie uprawnienia `storage` (do zapamiętania stanu checkboxa). Nie wysyła żadnych danych na zewnętrzne serwery — komunikuje się wyłącznie z bieżącą instancją SIO2, aby pobrać pozostałe strony rankingu i twoją listę zadań.
