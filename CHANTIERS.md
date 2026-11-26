# CHANTIERS — PPTX-CREATOR

État au **26/11/2026** (code inchangé depuis `6bd3de1` ; retest D-016 en fin de fichier).

## Décisions à trancher

Aucune.

## Chantiers restants, par priorité

Aucun. (Import .docx Word FR confirmé par l'utilisateur le 30/09/2026 sur
"Prompt Entretien IA.docx" ; LibreOffice jamais testé — à rouvrir si un
export LibreOffice est refusé.)

Écarts E1 à E4 constatés au retest du 26/11/2026 (bloc en fin de fichier),
rien corrigé : en attente de la décision de l'utilisateur sur la suite.

## Points à ne pas défaire

- Import .docx : style de titre reconnu par son *nom* dans
  `word/styles.xml` ("heading 1"), pas par son id — Word FR écrit l'id
  `Titre1` (constaté le 30/09/2026). Ne pas revenir à un test sur l'id.
- Diapo sans cartouche mais avec une intro (`renderContentSlide()`,
  `build.js`) : l'intro devient l'unique cartouche. L'alerte « contenu de
  cette diapositive » est réservée aux diapos réellement vides.

- `sectionIndex` sur les slides du mode "Depuis un thème"
  (`scratch-build.js`) : la section est connue à la génération, ne pas la
  laisser redeviner par `classifyContentSlides()` (heuristique réservée
  aux sources importées, où la section n'est pas connue). Vérifié le
  29/09/2026 sur une seule génération ("Créer une adresse mail…") : pas
  une garantie.

- Le mode "Adapter un PPTX existant" (`docs/index.html` id `mode-pptx`,
  dropzone `#file-input`, accepte `.pptx` et `.docx`) route selon
  l'extension : `.pptx` → `docs/js/source-extract.js` (lecture par position
  des formes/`xfrm` dans le XML des slides), `.docx` →
  `docs/js/doc-extract.js` (lecture par styles de paragraphe Word). Les deux
  produisent la même forme de modèle (`title`/`programme`/`contentSlides`/
  `closing`, voir l'en-tête de `build.js:227`) consommée par
  `assembleDeck()` — `generateDeckFromModel()` dans `build.js` est le point
  d'entrée partagé, ne pas dupliquer la logique de rendu si un troisième
  format source doit être ajouté un jour.
- `.doc` (Word 97-2003, format binaire OLE2, pas du XML) est **refusé**
  côté dropzone (`app.js`) avec un message renvoyant vers un
  réenregistrement en `.docx` — décision prise le 28/09/2026 : pas de
  bibliothèque JS fiable pour le lire côté navigateur, et un parseur maison
  (format OLE2/FIB) n'aurait pas pu être vérifié dans cet environnement. Ne
  pas réintroduire de tentative de lecture `.doc` sans un vrai fichier de
  test et un moyen de vérifier le résultat.
- L'import `.docx` ne lit que le texte et la structure (styles de titre) :
  les images éventuellement présentes dans le `.docx` source ne sont pas
  extraites — chaque diapositive de contenu retombe sur la bibliothèque
  d'illustrations comme n'importe quelle diapositive `.pptx` sans image
  propre (`pickImage()` dans `build.js`).

## Pistes d'amélioration

Règle 8bis du `CLAUDE.md` ; ne pas reproposer une piste écartée sans fait nouveau.

**Proposées, en attente**
_(aucune)_

**Écartées** (date — piste — raison)
_(aucune)_

## Retest du 26/11/2026 — rejeu génération, réimport et fusion (D-016)

Version testée : 6bd3de1358d5cf29eb25a7383a4a0c035b795af5
Données : fictives
Verdict : partiel (génération, ouverture Impress et aller-retour de la
bibliothèque conformes ; réimport et fusion d'un PPTX généré en échec)
Preuves :
- 7 PPTX produits (13, 12, 22, 22, 13, 27 et 32 diapos), tous ouverts par
  Impress en ligne de commande (export PDF, code retour 0) ; pages Impress
  = nombre de diapos affichées pour les 7.
- Génération depuis un .docx fictif : A 13 diapos, 1 alerte (diapo vide
  voulue) ; B 12 diapos, 0 alerte.
- Réimport « Adapter » d'un PPTX généré : 22 diapos, 4 alertes. Réenregistré
  par Impress avant réimport : 20 diapos, 2 alertes. Chemin « réviser »
  (`extractGeneratedDeckModel`) : 13 diapos, 1 alerte voulue, 2 parties
  ramenées à 1 (conforme au commentaire de `source-extract.js`).
- Fusion A + B : 27 diapos, 3 alertes, 7 « doublons » écartés. Fusion A
  réimporté + B : 32 diapos, 7 alertes.
- Bibliothèque : 9 entrées exportées, vidage, import → 9 sur 9 octets
  identiques ; ré-import → 0 importé, 9 ignorés ; 2e export = 1er export.
Écarts à corriger avant diffusion (aucun corrigé, aucun code modifié) :
- E1. `extractSourceModel` (`source-extract.js:466-498`) suppose l'ancienne
  charte (diapo 1 titre, 2 programme, suite = contenu, lues par numéro de
  fichier). Sur un PPTX généré il ingère les diapos du modèle (« Le
  Département… », « Sommaire », « 1300 ») et 3 diapos orphelines (16
  fichiers pour 13 diapos affichées, d'où « Titre de la partie » et « Titre
  de la diapositive » avec alerte). Aucune garde ne dit qu'un PPTX généré
  n'est pas une entrée valable (`index.html:170` : « anciens PPTX (ancienne
  charte) »). Persiste après réenregistrement par Impress (20 diapos).
- E2. Fusion : le sommaire (diapo 5) affiche « Éducation & Jeunesse / 1300 /
  Entretien… / Éducation & Jeunesse » ; les vrais noms de parties sont sur
  des diapos « Sommaire » parasites (7 et 21).
- E3. `doc-extract.js` n'écrit aucun `sectionIndex` (0 occurrence, 4 dans
  `scratch-build.js`) : le classifieur regroupe par mots-clés. .docx fictif
  A : 5 diapos sous la 1re partie, la 2e listée au sommaire sans séparateur
  ni diapo. Avec `sectionIndex` simulé en mémoire : répartition 2 + 3
  correcte. Même défaut que celui corrigé le 29/09/2026 en mode « Depuis un
  thème ».
- E4. Un séparateur de partie (titre seul) relu comme diapo de contenu vide
  affiche « contenu de cette diapositive » en alerte (« Comprendre les mots
  de passe » au réimport).
- Mineur. Après réimport d'un PPTX généré : bibliothèque de 4 à 9 entrées
  (libellés = titres de diapos ; non vérifié si ce sont des copies des 4
  images semées). Dédoublonnage par libellé + taille en octets : deux
  images de même libellé et même taille, la 2e est perdue en silence
  (constaté sur données fictives).
Limites :
- D-016 introuvable (ni dépôt, ni historique Git, ni conteneur) : support
  fictif de remplacement (2 .docx, 4 PNG), ce n'est PAS D-016 ; les alertes
  réellement vues dans Impress ne sont pas reproduites à l'identique.
- Harnais Node (code du dépôt chargé tel quel, IndexedDB simulé), pas le
  navigateur ; Impress en ligne de commande, pas à l'écran ; ni PowerPoint
  ni rendu visuel (débordements, lisibilité) contrôlés.
- « Alerte » = texte « CONTENU MANQUANT ». Hypothèse non vérifiée : ce sont
  celles vues dans Impress.
- Base64 corrompu non testé de façon représentative (l'`atob` simulé est
  tolérant, celui du navigateur lève une erreur).
