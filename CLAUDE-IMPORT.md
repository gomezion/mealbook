# Importing from Claude

Mealbook has no AI built in. Instead, you chat with Claude as usual, and Claude replies with a block of
text (JSON) that you paste into the app. This file describes that format, so any Claude chat can produce it.

## The everyday flow

1. In the app, go to **More → Meal ideas from Claude → Copy prompt**. The prompt already lists your pantry,
   your favorite recipes, your household, your stores and your budget, and it includes the format below.
2. Paste it into Claude. Attach photos of your pantry, fridge or counters if you like.
3. Copy Claude's whole reply. It's fine to include the text around the code block.
4. In the app, go to **Recipes → ⬇ (Import) → From Claude**, paste, tap **Preview**, then **Add to Mealbook**.

The new recipes get the tag `claude idea`. Find them under the **Claude ideas** filter on the Recipes tab.
They work like every other recipe: cook mode, add to plan, cook log, photos.

To convert a single recipe (a link, a photo of a cookbook page, or a PDF page), use
**More → Converting a recipe? → Copy conversion prompt**, and paste the reply the same way.

## The format

```json
{
  "summary": "Optional. One or two sentences shown above the preview.",
  "pantry": ["Optional. Items Claude saw in your photos. You can add them to your pantry."],
  "recipes": [
    {
      "title": "Coconut Lime Chicken Thighs",
      "category": "Main",
      "tags": ["chicken", "quick"],
      "servings": 4,
      "time": "35 min",
      "ingredients": [
        "1 ½ lb chicken thighs",
        "1 can coconut milk",
        "## Rice",
        "1 ½ c jasmine rice"
      ],
      "steps": [
        "Sear the chicken 5 min per side.",
        "Add coconut milk and simmer 15 min."
      ],
      "notes": "Optional. Why this fits, swaps, and so on.",
      "toBuy": ["1 bunch cilantro"],
      "estCost": 2
    }
  ],
  "groceries": [
    { "name": "cilantro", "qty": "1 bunch", "store": "Aldi", "price": 0.99, "forRecipe": "Coconut Lime Chicken Thighs" }
  ],
  "budget": 0.99
}
```

### Field notes

| Field | Required | Notes |
| --- | --- | --- |
| `recipes[].title` | yes | |
| `recipes[].ingredients` | yes | One string per ingredient, amount first. A string starting with `## ` is a section heading. |
| `recipes[].steps` | yes | One string per step. Times like `20 min` become tap-to-start timers. |
| `recipes[].category` | no | One of: Breakfast, Soup/Stew, Main, Curry, Mexican, Asian, Pasta, Salad, Sides, Dessert, Drinks. Guessed if missing. |
| `recipes[].servings` | no | Number. Defaults to 4. Used for scaling and leftovers. |
| `recipes[].tags`, `time`, `notes`, `source`, `url` | no | |
| `recipes[].toBuy` | no | Things to buy for this recipe. Added to the grocery list if there's no `groceries` list. |
| `recipes[].estCost` | no | Rough dollars of extra groceries. Shown in the notes. |
| `groceries` | no | Combined shopping list. Each item is a string or `{name, qty, store, price, forRecipe}`. `store` is Aldi, Food Lion or Harris Teeter. |
| `pantry` | no | Strings. Offered as pantry additions. |
| `summary`, `budget` | no | Shown in the preview. |

The app is forgiving: it also accepts a bare list of recipes, a single recipe object, `name` instead of
`title`, `instructions` or `directions` instead of `steps`, code fences, and text before or after the JSON.
