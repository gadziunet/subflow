# Changelog

## [1.0.7]
- Pobierane napisy zapisywane w UTF-8 z BOM (poprawne polskie znaki w odtwarzaczach i telewizorach)
- Wczytywanie plików UTF-16 oraz wybór kodowania dla starszych plików (np. Windows-1250)

## [1.0.6]
- Usunięte pole klucza API (tryb self-hosted): lista silników pokazuje tylko te z kluczem w env, razem z modelem
- Log przy starcie pokazuje aktywne silniki

## [1.0.5]
- Strona pokazuje aktualną wersję aplikacji
- Modele AI: przy złej liczbie linii w odpowiedzi porcja jest dzielona i tłumaczona ponownie
- Dokładniejsze polecenie dla modeli AI (wymagana liczba linii)

## [1.0.4]
- Nowy silnik: Scaleway AI (domyślny model qwen3.8-27b)

## [1.0.3]
- Pole klucza API jest ukryte, gdy wybrany silnik ma klucz ustawiony na serwerze

## [1.0.2]
- Domyślny model Gemini: gemini-3.5-flash-lite (gemini-2.5-flash został wyłączony przez Google)
- Błąd dostawcy pokazuje komunikat z API, nie tylko kod HTTP

## [1.0.1]
- Poprawka: dodawanie kilku plików naraz (wcześniej dodawał się tylko pierwszy)

## [1.0.0]
- Pierwsza wersja
