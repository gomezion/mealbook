# Mealbook

A recipe, meal-planning and grocery app for our kitchen. It's a web app that installs on an Android phone
like a regular app and works offline. Everything you add (recipes, photos, plans, lists) is saved on the
phone itself.

## What it does

- **Recipes.** All 88 recipes from the PDF are pre-loaded, including the handwritten notes. Search by name,
  ingredient or tag. Filter by category, Favorites, Quick, "Not made lately" or Claude ideas.
- **Interactive recipe view.** Tap an ingredient to cross it out. Tap a step to check it off. Use − and + to
  scale servings, and every amount updates.
- **Cook mode.** Keeps the screen on and shows bigger text. The next step is highlighted. Any time in a step
  ("simmer 20 min") is a button that starts a timer, which beeps and vibrates when done.
- **Cook log.** Each time you make something, log the date, a star rating, notes and photos. The latest photo
  becomes the recipe's picture. Ratings feed the Favorites filter and the "Top rated" sort.
- **Weekly plan.** Breakfast, lunch and dinner for each day. When you add a dinner, leftovers are added to the
  next day's lunch automatically, up to your limit (2 by default, set in More). If a recipe makes more than
  you want, the app suggests scaling it down.
- **Pantry.** A checklist of what's on hand, with ★ for staples you always want stocked. Every recipe shows
  "8 of 10 on hand", and the **What can I make?** filter lists recipes you can mostly make now.
- **Grocery list.** One tap builds it from the week's plan. It combines amounts across recipes, skips what's
  in the pantry, and groups by aisle. Tap a store tag to assign Aldi, Food Lion or Harris Teeter (it
  remembers your choice next time), then switch to **By store**. Out-of-stock staples are offered with one tap.
- **Import from a website.** Paste a link, or use Android's Share button → Mealbook from Chrome.
- **Import from Claude.** Meal ideas from pantry photos, in a format the app reads. See
  [CLAUDE-IMPORT.md](CLAUDE-IMPORT.md).
- **Backup.** More → Download backup saves everything, photos included, to one file.

---

## Setup: put it online with GitHub Pages (free, about 10 minutes)

You'll do this once on a computer. You don't need to install anything.

### 1. Unzip the app

Download `mealbook.zip` and unzip it. You'll get a folder named `mealbook` containing `index.html`,
`sw.js`, `manifest.webmanifest`, two `.md` files, and the folders `css`, `js`, `data` and `icons`.

### 2. Create a repository

1. Go to [github.com](https://github.com) and sign in.
2. Click the **+** in the top-right corner, then **New repository**.
3. **Repository name:** `mealbook`.
4. Choose **Public**. Free GitHub accounts can only host Pages sites from public repositories. Note that
   anyone who finds the repository can read its files, which includes the recipe list from your PDF and your
   notes on it. Your cook logs, photos, pantry and plans are never uploaded; they stay on your phone.
5. Leave everything else as it is. Don't add a README. Click **Create repository**.

### 3. Upload the files

1. On the new, empty repository page, click the link **uploading an existing file**.
2. Open the unzipped `mealbook` folder on your computer, select **everything inside it** (all files and the
   four folders), and drag it onto the GitHub page. Drag the contents, not the `mealbook` folder itself, so
   that `index.html` ends up at the top level.
3. Wait until every file is listed, then click **Commit changes** at the bottom.
4. Check: the repository's main page should now show `index.html` in the list, next to the `css`, `js`,
   `data` and `icons` folders.

### 4. Turn on GitHub Pages

1. In the repository, click **Settings** (the gear tab at the top).
2. In the left sidebar, click **Pages**.
3. Under **Build and deployment → Source**, choose **Deploy from a branch**.
4. Under **Branch**, choose **main** and **/ (root)**, then click **Save**.
5. Wait 1 to 2 minutes and refresh the page. A box at the top will say
   **Your site is live at `https://YOUR-USERNAME.github.io/mealbook/`**. That's your app's address.

### 5. Install it on your phone

1. Open that address in **Chrome** on your Android phone.
2. Tap the **⋮** menu, then **Add to Home screen** (or **Install app**), then **Install**.
3. Open Mealbook from your home screen. Your 88 recipes are already there.

### 6. First things to do in the app

1. **Pantry tab:** tap **Add common basics**, then remove what you don't have and add what you do.
2. **Plan tab:** tap **+ Add** on a day and pick recipes.
3. **Groceries tab:** tap **Build from this week's plan**.
4. **More tab:** tap **Download backup** every so often and save the file in Google Drive.

## Updating the app later

If you get new versions of these files, open the repository on GitHub, click **Add file → Upload files**,
drag in the new files (the same way as before), and click **Commit changes**. Your phone picks up the new
version the next time you open the app with internet. Your recipes and data on the phone are not affected.

## Where your data lives

- Recipes you add, cook logs, photos, the pantry, plans and grocery lists are stored in the browser on your
  phone. They aren't uploaded anywhere, and they don't sync between devices.
- Clearing Chrome's site data for the app, or uninstalling Chrome, deletes them. Use **More → Download
  backup** regularly, and **More → Restore backup** to bring everything back, including on a new phone.
- Importing from a website sends the page address through a free public relay service (because browsers
  block apps from reading other sites directly). If a site won't import, paste the recipe text instead, or
  ask Claude to convert it.

## Files

| Path | What it is |
| --- | --- |
| `index.html` | The app page |
| `css/styles.css` | Look and layout |
| `js/app.js` | Screens and features |
| `js/parse.js` | Ingredient parsing, scaling, timers, aisles, and the importers |
| `js/db.js` | On-device storage |
| `data/seed-recipes.json` | The 88 recipes from the PDF, loaded the first time the app opens |
| `sw.js`, `manifest.webmanifest`, `icons/` | What makes it installable and work offline |
| `CLAUDE-IMPORT.md` | The paste format for meal ideas from Claude |
