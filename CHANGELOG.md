# Changelog

Code & Blocks WordPress MCP · Code & Blocks by Marijan

## 1.4.2

Verbinden klappt auch bei Hostern, die Zugangsdaten entfernen. Plugin 1.3.3.

- **Verbinden ohne `.htaccess`-Änderung:** Manche Hoster entfernen den `Authorization`-Header, WordPress meldet dann „Du bist derzeit nicht angemeldet“. Der Server schickt die Zugangsdaten zusätzlich in einem eigenen Header, den das Plugin ab 1.3.3 liest. WordPress prüft das Anwendungspasswort wie bisher.
- **Klare Fehlermeldung:** Kommen die Zugangsdaten nicht an, sagt die Meldung, was zu tun ist.
- **Anwendungspasswort selbst eintragen:** Im Portal unter Seiten, falls die Weiterleitung zu WordPress nicht klappt.
- **Tests:** 67.

## 1.4.1

Sicherheitsupdate nach Code-Review und Security-Audit. Plugin bleibt bei 1.3.2.

- **KI-Client erlauben:** Nach der Anmeldung mit WordPress fragt der Server, ob der KI-Client Zugriff bekommen soll. Bisher genügte es, dass ein Administrator angemeldet war und eine fremde Seite die Anmeldung auslöste.
- **Freigaben und „Nur lesen“:** `_method` und `rest_route` sind in Anfragen gesperrt. Damit ließ sich aus einer Leseanfrage eine Schreibanfrage machen.
- **Freie REST-Anfragen und Inhalts-Tools** erreichen keine Bridge- und Sammel-Endpunkte mehr. Benutzer, Plugins, Themes und Einstellungen lassen sich nicht mehr über die Inhalts-Tools ändern. Vom Betreiber gesperrte Tools bleiben auch über `rest_request` gesperrt.
- **Datenschutz-Sperre** erkennt anders geschriebene Pfade (`%75sers`, `//`, `%5Fembed`).
- **Interne Adressen:** IPv4-Adressen in IPv6-Schreibweise (`::ffff:127.0.0.1`, NAT64, 6to4) sind gesperrt.
- **Verbinden:** Eine Website kann sich nicht mehr unter der Adresse einer anderen eintragen. Rücksprung-Adressen und Links nur noch mit http(s).
- **Stabilität:** Größenlimits für Antworten von Websites, Textauswertung ohne lange Rechenzeiten, Seitenprüfung in einem eigenen Thread mit Zeitlimit.
- **Tageslimit:** gilt auch bei gleichzeitigen Aufrufen, leerer Seiten-ID und `all_sites`, bleibt nach Trennen und neu Verbinden bestehen und verbraucht keine Freigaben mehr.
- **Betreiber-Anmeldung für KI-Clients** verrät nicht mehr, ob das Passwort oder der Code falsch war.
- **Abhängigkeiten:** node-html-parser 9, cross-spawn 7.1.2 (`npm audit` ohne Meldungen).
- **Tests:** 64.

## 1.4.0

Login zuverlässiger, Übersicht für den Betreiber, API-Calls pro Website. Plugin 1.3.2.

- **Anmelden mit WordPress:** Die Adresse geht in jeder üblichen Schreibweise (ohne `https://`, mit `/wp-admin` oder `/wp-login.php`). Mehrere Tabs stören sich nicht mehr. Ist das Anwendungspasswort ungültig, erklärt die Meldung, was zu tun ist.
- **Betreiber-Anmeldung bleibt erhalten:** Wer als Betreiber angemeldet ist und „Portal öffnen“ klickt, wählt zwischen Betreiber-Ansicht und Kundenanmeldung.
- **Alle Websites:** Neue Seite für den Betreiber mit allen Kunden, ihren Websites, Status und API-Calls.
- **API-Calls:** Erfolgreiche Aufrufe werden pro Website und Tag gezählt (nur die Anzahl, 400 Tage). Der Betreiber kann pro Website ein Tageslimit setzen. Standard ist unbegrenzt.
- **Plugin:** Über das Portal verbundene Websites kennen jetzt die Server-Adresse, die Anmeldung bricht dort nicht mehr ab.
- **Tests:** 42.

## 1.3.3

- **Cloudflare erkannt:** Blockiert Cloudflare den Server mit einer Browser-Prüfung („Just a moment…“), kommt eine klare Meldung mit Anleitung statt HTML-Schnipseln.
- **Tests:** 36.

## 1.3.2

Verbinden verständlicher und robuster. Plugin 1.3.1.

- **Plugin erklärt den Ablauf:** Schritt-für-Schritt-Anleitung, solange die Seite nicht verbunden ist (woher der Code kommt, was beim Verbinden passiert). Nach dem Verbinden eine Anleitung für Claude mit Kopier-Knopf für die Connector-Adresse.
- **Ehrlicher Status im Plugin:** „Verbunden“ erst, wenn der Server die Verbindung bestätigt hat oder das Anwendungspasswort benutzt. Sonst „Nicht fertig verbunden“ mit Knopf „Freigabe entfernen“. Bisher zeigte das Plugin „Verbunden“, auch wenn der Server die Verbindung nie übernommen hatte.
- **Server bestätigt die Verbindung an das Plugin** (`cbmcp/v1/link/set`) und meldet das Trennen (`cbmcp/v1/link/clear`). Ältere Plugins ignorieren das.
- **Aufräumen bei Fehlern:** Bricht das Verbinden ab, nachdem WordPress ein Anwendungspasswort ausgestellt hat, widerruft der Server es sofort wieder. Fehler stehen jetzt im Container-Log (`[connect] failed …`).
- **Klarere Fehlermeldungen** beim Verbinden (abgelaufen, anderer Browser) und beim Anmelden einer nicht verbundenen Seite.
- **Verbindungscode für eigene Seiten:** Im Portal unter Seiten kann jedes Konto, auch das eigene des Betreibers, einen Code für das Plugin erzeugen.
- **Fertige Nachricht für Kunden:** Beim Anlegen eines Kunden gibt es eine kopierbare Anleitung mit Server-Adresse und Code.
- **Rate-Limit:** Beim Verbinden zählen nur falsche Codes. Bisher war nach drei Versuchen für 15 Minuten Schluss.
- **Tests:** 35.

## 1.3.1

Sicherheitsupdate. Plugin bleibt bei 1.3.0.

- **Schutz vor internen Adressen (SSRF):** Alle ausgehenden Anfragen sperren localhost, private Netze, Docker-Netz und Cloud-Metadaten beim Verbindungsaufbau (auch bei DNS-Rebinding). Weiterleitungen von WordPress-Seiten nur auf denselben Host, kein Wechsel von https auf http. `http://`-Seiten nur noch mit `ALLOW_PRIVATE_FETCH=true`.
- **Verbinden mit Code:** Bestätigungsseite mit Zielkonto. Ohne Bestätigung im selben Browser geht es nicht weiter.
- **Freigaben:** Freie REST-Anfragen mit Schreibzugriff (POST, PUT, PATCH, DELETE) sind freigabepflichtig. Damit lassen sich die anderen Freigaben nicht mehr über `rest_request` umgehen. Wird bei bestehenden Konten automatisch aktiviert.
- **Datenschutz:** Sperre für personenbezogene Daten erweitert (`_embed`, Mitglieder-, Abo-, Buchungs- und Formular-Endpunkte, Abilities, Tabellen aus der SQL-Abfrage statt Textsuche, `menu_order` löst nicht mehr fälschlich aus). Dokumentiert als bestmöglich.
- **Betreiber-Ansicht:** Kundenbereiche sind für den Betreiber nur lesend.
- **Tokens:** feste Tokens laufen ab (30 bis 365 Tage) und zeigen, wann sie zuletzt benutzt wurden. Bestehende bekommen 365 Tage.
- **Schlüssel:** `SECRET_KEY` akzeptiert den Inhalt von `secret.key` (64 Hex-Zeichen). Anleitung und Statusanzeige auf der Seite Sicherheit. Warnung beim Start, wenn `SECRET_KEY` und `secret.key` nicht zusammenpassen.
- **Zwei-Faktor:** Schutz gegen doppelt verwendete Codes bleibt über Neustarts erhalten.
- **Performance:** Einstellungen und Grenzen werden pro Anfrage nur einmal gelesen.
- **Tests:** 32 statt 13 (Schutz vor internen Adressen, Bestätigung, Freigaben, Datenschutz-Sperre, Betreiber-Ansicht).

## 1.3.0

Kundenbereiche, Anmeldung mit WordPress, Pseudonymisierung, Löschfristen, Export und Löschung, Zugriffsprotokoll, Zwei-Faktor für den Betreiber, Umstieg auf SQLite.

## 1.2.0

Verwaltungsoberfläche, Ein-Klick-Verbindung, Freigaben, Aktivitätsprotokoll, Updates.

## 1.1.0

Meta-Felder, Datenbank, Abilities, Cron, Test-Mail, Entwurfskopien, Vorschau-Links, Seiten-Audit, Skills, Stockbilder.

## 1.0.0

Erste Version.
