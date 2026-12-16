# Modèle — hypothèses, formules et limites

## 1. Pipeline d'une prédiction

1. Validation stricte des entrées.
2. **Lambdas statistiques** (λ domicile, λ extérieur) — indépendants des cotes.
3. **Ajustement contextuel Groq** (facultatif) : delta additif borné, validé par Python.
4. **Matrice Poisson + Dixon-Coles** avec les λ finaux → score le plus probable, Top 3, 1X2, Over/Under.
5. **Lambdas bookmaker** (modèle séparé) : comparaison et contrôle uniquement.
6. **VALUE** : même marché, probabilité bookmaker sans marge, seuil strict de +3 points.

Le modèle bookmaker ne remplace **jamais** silencieusement le modèle statistique ; s'il est non calculable, c'est affiché.

## 2. Poisson + Dixon-Coles

`P(x,y) ∝ Pois(x; λh) · Pois(y; λa) · τ(x,y)` avec

| score | τ |
|---|---|
| 0-0 | 1 − λh·λa·ρ |
| 0-1 | 1 + λh·ρ |
| 1-0 | 1 + λa·ρ |
| 1-1 | 1 − ρ |
| autres | 1 |

- Les quatre ajustements se **compensent exactement** : la masse totale est conservée (testé). La renormalisation finale ne compense que la troncature de la grille (grille adaptative, masse omise < 1e-7, retournée dans `grid.omitted_mass`).
- Une combinaison (λ, ρ) qui rendrait un τ ≤ 0 est **refusée** (probabilité négative impossible).
- ρ corrige la dépendance entre faibles scores. Ce n'est **pas** une mesure du rythme du championnat.

## 3. RHO par ligue

| Ligue | ρ | statut |
|---|---|---|
| Ligue 1 | −0,10 | valeur initiale du projet, non calibrée |
| Premier League | −0,08 | valeur initiale du projet, non calibrée |
| La Liga | −0,12 | valeur initiale du projet, non calibrée |
| Bundesliga | — | **à calibrer** → ρ = 0 (neutre), affiché « non calibré » |
| Serie A | — | **à calibrer** → ρ = 0 (neutre), affiché « non calibré » |

« Neutre » signifie « aucune correction spécifique », pas « paramètre appris ».

## 4. Lambdas statistiques

```
λ_dom = home_avg × Att(dom) × Def(ext)
λ_ext = away_avg × Att(ext) × Def(dom)
```

`Att` et `Def` sont des forces **relatives** (1 = moyenne de ligue), obtenues par **mélange convexe** de trois sources :

| source | poids | contenu |
|---|---|---|
| forme | 0,45 | 6 derniers matchs (tous lieux), poids `0,85^i` (récent d'abord), mêlés aux xG |
| lieu | 0,40 | 5 derniers matchs dans le lieu du match à venir |
| autre lieu | 0,15 | 5 derniers matchs dans l'autre lieu (force générale) |

- **Pas de double comptage** : les sources se recoupent (les 6 derniers contiennent souvent des matchs déjà dans « 5 dom / 5 ext »). On **mélange des estimations** d'une même quantité (moyenne pondérée) ; on n'additionne jamais les mêmes buts. Si une source manque, les poids sont renormalisés sur celles qui restent.
- **xG** : part max 50 % de la composante forme, multipliée par la couverture (matchs avec xG / 6). xG absents : on ne les remplace jamais par une valeur inventée ; seule la confiance baisse.
- **Rétrécissement** vers 1 : `rel' = (n·rel + 4)/(n + 4)` — peu de matchs ⇒ forte prudence.
- λ bornés dans [0,15 ; 4,5] ; après ajustement Groq, plancher 0,10.
- Poids, décroissance, rétrécissement : **hypothèses de départ**, non optimisées (voir `config.py`).

**Limites** : moyennes de buts de ligue génériques (1,45 dom / 1,15 ext) identiques pour les 5 ligues ; pas de force de l'adversaire dans la forme récente ; aucun backtest.

## 5. Cotes

- Probabilité implicite : `1/cote`. Cote strictement > 1,00.
- **Retrait de marge : normalisation proportionnelle** (la marge est supposée répartie proportionnellement). Limite : ignore le biais favori/outsider (Shin, méthode de la puissance…).
- Over/Under : les deux côtés d'une ligne sont nécessaires ; sinon la ligne est « non évaluable ».
- **Double chance** : 3 issues qui se recoupent (somme équitable = 2) → normalisation à 2. Elle sert au contrôle de cohérence et à la VALUE DC, mais **n'est pas** une observation indépendante pour estimer les λ.
- Contrôles : marge négative, marge > 25 %, P(Over) non décroissante entre lignes, double chance incohérente avec le 1X2.

## 6. Lambdas bookmaker

Moindres carrés (Nelder-Mead sur les log-λ) entre les probabilités du modèle (1, X, 2 et P(Over) de chaque ligne complète) et les probabilités sans marge du bookmaker, avec le même ρ.

- **1X2 complet obligatoire** (il fixe l'écart et, via le nul, le total). Over/Under seul ne sépare pas les deux équipes → « non calculable ».
- Erreur d'ajustement > 2 points ⇒ statut « incohérent » avec avertissement.

## 7. Groq (rôle limité)

Il ne calcule **ni** Poisson, ni Dixon-Coles, ni probabilité, ni VALUE. Il propose `delta_home`, `delta_away` ∈ [−0,4 ; +0,4], une justification, les faits fournis vs les hypothèses, et un niveau d'incertitude. Python **refuse** (n'écrête pas) toute réponse hors limites ou mal formée. Aucun contexte ⇒ aucun appel, aucun ajustement forcé. Clé absente ou panne ⇒ modèle statistique seul, signalé.

## 8. VALUE

`VALUE ⇔ P_modèle − P_book_sans_marge > 3 points` (comparaison **stricte**, en points de pourcentage — pas 3 % relatifs ; les erreurs d'arrondi flottant sont neutralisées : exactement 3,0 ⇒ pas de VALUE).

- Même marché uniquement (1X2↔1X2, Over/Under↔Over/Under, DC↔DC). **Jamais** de VALUE « score exact » (aucune cote de score exact n'est collectée).
- Données insuffisantes ⇒ `DONNEES_INSUFFISANTES`, jamais « pas de VALUE » par défaut.
- Une alerte est affichée si le total de buts du modèle s'écarte de plus de 0,6 but de celui du marché : une VALUE très élevée est alors plus souvent une erreur de saisie qu'une opportunité.

## 9. Statistiques personnelles

Calculées **uniquement sur les matchs évalués** (un match sans résultat n'est pas un échec). Top 1 = score exact identique ; Top 3 = score réel dans les 3 scores proposés. **Bilan VALUE** = sélections VALUE réalisées / sélections VALUE évaluées (unité : une sélection). Pas de ROI : mises et cotes réellement jouées ne sont pas enregistrées.

## 10. Indice de confiance

Basé sur la **complétude** des données (stats domicile/extérieur manquantes, xG absents, moins de 5 matchs) — pas sur la qualité prédictive du modèle, non mesurée. Il baisse aussi quand les λ ont dû être ramenés dans les bornes.
