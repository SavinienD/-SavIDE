# Réponses enregistrées de l'app Gemini (images)

Construites d'après le format documenté par les clients libres de gemini.google.com
(HanaokaYuzu/Gemini-API, `gemini_webapi`, `_parse_candidate`, `_get_full_size_image`, 2026) :
`candidate[12]` champ 7 → `[0]` liste des images, URL `[0][3][3]`, texte alternatif `[0][3][2]`,
identifiant `[1][0]` ; champ creux possible dans le dictionnaire final (clé "8").
NON vérifiées sur une vraie réponse du compte (aucun profil Gemini web connecté le 09/12/2026).

- image_stream.txt : flux StreamGenerate (2 trames, la 2e avec l'image).
- image_stream_sparse.txt : même image dans la forme creuse (`{"8": …}`).
- full_size.txt : réponse batchexecute du RPC c8o8Fe (adresse de l'original).
