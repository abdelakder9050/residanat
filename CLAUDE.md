# Résidanat 2027 — notes pour Claude (maintenance de l'app)

Ce dépôt **est** l'app de planning de Dr Abdelkader. Le téléphone (APK) et le PC (EXE) affichent ces fichiers :
- **Téléphone** : l'APK a une copie de l'app et télécharge toute nouvelle version publiée ici au lancement suivant
  (empreintes SHA-256 vérifiées, retour automatique à l'ancienne version si l'app ne démarre pas).
- **PC** : une petite coque locale charge ce site à chaque ouverture et relaie ses notifications à Windows.

L'ancien artefact Claude « pre » n'est plus utilisé : ne fais **aucune** modification là-bas, seulement ici.

## Règle absolue : le programme
- `index.html` = l'app d'origine **octet pour octet**, plus une seule ligne : `<script src="res-cloud.js"></script>`
  juste après `<head><meta charset=utf8>`. Retirer cette ligne doit redonner exactement l'original.
- Ne change **rien** au programme (planning, cours, durées, textes, style) sans une demande explicite de Dr Abdelkader.
- Avant toute publication qui touche `index.html`, vérifie que le programme est identique jour par jour
  (`getPlan(d)` pour chaque jour de `S.start` à `S.exam`) entre l'ancienne et la nouvelle version, sauf le changement demandé.
- `res-cloud.js` (synchro Firebase, notifications, chrono, sauvegardes) ne modifie jamais le programme.
- Rappels (prières, salle, routine Rx, marche, coucher, impression des résumés, garde, bilan) : `dayRows(d)` dans
  `res-cloud.js` recalcule la ligne du temps de l'onglet Jour avec les fonctions de l'app (`getPlan`, `prTimes`,
  `tlRows`, `rxRows`, `gymElig`). Si la ligne du temps change dans `index.html`, garde `dayRows` identique (test : t_rem2).

## Publier une modification (sans réinstaller sur le téléphone ni sur le PC)
1. Modifie le fichier voulu.
2. Dans `version.txt` : augmente `v` de 1, et recalcule les lignes `fichier sha256` de
   `index.html`, `res-cloud.js`, `icon-512.png`, `sw.js`.
3. `min` = code APK minimal (3 aujourd'hui). Ne l'augmente que si la modification a besoin d'une APK plus récente.
4. Pousse sur `main` : GitHub Pages publie à `https://abdelakder9050.github.io/residanat/`.

## Données (Firebase, projet `residanat-a3fba`)
- `users/{uid}/res/*` : progression ; `users/{uid}/bk/*` : sauvegarde quotidienne (14 jours) ;
  `users/{uid}/wk/{appareil}` : minutes du chrono de chaque appareil (le temps d'étude du jour est leur somme) ;
  `users/{uid}/tmr/now` : chrono partagé — dernier geste (Démarrer/Pause/Reprendre/↺) ; chaque appareil en déroule
  le même enchaînement 50/10 min, rien n'est écrit aux changements automatiques de phase.
- Règles : chaque compte ne lit et n'écrit que `users/{son uid}`. Les inscriptions sont désactivées.

## Ce qui n'est pas ici
- Le code natif (APK Android, coque PC) et la **clé de signature de l'APK** sont dans la copie privée
  « Residanat2027-projet-prive.zip » de Dr Abdelkader. Demande-la-lui pour toute modification native.
  Une APK signée avec une autre clé ne s'installe pas par-dessus la sienne.
- Pour refaire l'APK, prends `res-cloud.js` de ce dépôt (la version la plus récente), pas celui de la copie privée.
- Ne mets jamais de clé de signature ni de mot de passe dans ce dépôt public.
