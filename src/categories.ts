// Categories and the groups they belong to.
import { z } from "zod";
import type { Db } from "./db.ts";
import { type In, args, count, exists, filled, id, nameOf, opt } from "./util.ts";

const SEED: [string, string, string[]][] = [
  ["Income", "income", ["Salary", "Interest", "Government benefits", "Tax refund", "Other income"]],
  ["Housing", "expense", ["Rent", "Mortgage interest", "Property tax", "Home insurance", "Home maintenance"]],
  ["Utilities", "expense", ["Electricity", "Gas and heat", "Water", "Internet", "Phone"]],
  ["Food", "expense", ["Groceries", "Restaurants", "Coffee", "Alcohol"]],
  ["Transport", "expense", ["Fuel", "Transit", "Parking", "Car insurance", "Car maintenance", "Rideshare"]],
  ["Shopping", "expense", ["Household", "Clothing", "Electronics", "Gifts"]],
  ["Health", "expense", ["Pharmacy", "Medical", "Fitness"]],
  ["Fun", "expense", ["Subscriptions", "Entertainment", "Hobbies", "Travel"]],
  ["Money", "expense", ["Bank fees", "Interest paid", "Life insurance", "Taxes", "Donations"]],
  ["Family", "expense", ["Childcare", "Education", "Pets"]],
];
export function seedCategories(db: Db) {
  for (const [group, kind, names] of SEED) {
    const parent = db.insert("INSERT INTO categories(name, kind) VALUES(?, ?)", group, kind);
    for (const n of names) db.run("INSERT INTO categories(name, kind, parent_id) VALUES(?, ?, ?)", n, kind, parent);
  }
}

export const categoryList = (db: Db) => ({
  categories: db.all(
    `SELECT c.id, c.name, c.kind, c.parent_id, p.name AS "group", (SELECT count(*) FROM splits s WHERE s.category_id = c.id) AS used
     FROM categories c LEFT JOIN categories p ON p.id = c.parent_id ORDER BY COALESCE(p.id, c.id), c.parent_id IS NOT NULL, c.name`,
  ),
});

const hasChildren = (db: Db, category: number) =>
  !!db.value("SELECT EXISTS(SELECT 1 FROM categories WHERE parent_id = ?)", category);

export const CategorySave = args({
  id: opt(id(), "Leave out to create a new category."),
  name: opt(z.string()),
  parent_id: opt(id(), "Group to put it under. Leave out for a new top level group."),
  kind: opt(z.enum(["expense", "income"]), "Needed for a new top level group. Children take the group's kind."),
});
export function categorySave(db: Db, a: In<typeof CategorySave>) {
  let kind: string | null | undefined = a.kind;
  if (a.parent_id) {
    const p = db.get("SELECT kind, parent_id FROM categories WHERE id = ?", a.parent_id);
    if (!p) throw new Error(`there is no category with id ${a.parent_id}`);
    if (p.parent_id || a.id === a.parent_id) throw new Error("categories only go two levels deep");
    if (a.id && hasChildren(db, a.id))
      throw new Error("this is a group with categories inside it, so it can't go under another group");
    kind = p.kind;
  }
  const name = filled(a.name);
  if (name && db.value("SELECT 1 FROM categories WHERE name = ? COLLATE NOCASE AND id IS NOT ?", name, a.id))
    throw new Error(`there is already a category called ${name}`);
  let category = a.id;
  if (category) {
    exists(db, "categories", category);
    db.run(
      "UPDATE categories SET name = COALESCE($name, name), parent_id = COALESCE($parent, parent_id), kind = COALESCE($kind, kind) WHERE id = $id",
      { id: category, name, parent: a.parent_id, kind },
    );
    db.run("UPDATE categories SET kind = (SELECT kind FROM categories WHERE id = $id) WHERE parent_id = $id", {
      id: category,
    });
  } else {
    if (!name) throw new Error("a new category needs a name");
    if (!kind) throw new Error("a new group needs a kind, expense or income");
    category = db.insert("INSERT INTO categories(name, parent_id, kind) VALUES(?, ?, ?)", name, a.parent_id, kind);
  }
  return { summary: `Saved category ${nameOf(db, "categories", category)}`, id: category };
}

export const CategoryDelete = args({
  id: id(),
  move_to: opt(id(), "Where its transactions and rules should go. Needed if the category is in use."),
});
export function categoryDelete(db: Db, a: In<typeof CategoryDelete>) {
  const name = nameOf(db, "categories", a.id);
  if (hasChildren(db, a.id)) throw new Error(`${name} still has categories inside it`);
  const uses = [
    ["splits", "category_id"],
    ["rules", "category_id"],
    ["loans", "interest_category_id"],
  ];
  if (a.move_to) {
    exists(db, "categories", a.move_to);
    if (a.move_to === a.id) throw new Error("pick a different category to move things to");
    for (const [t, col] of uses) db.run(`UPDATE ${t} SET ${col} = ? WHERE ${col} = ?`, a.move_to, a.id);
  } else {
    const used = uses.reduce((n, [t, col]) => n + db.value(`SELECT count(*) FROM ${t} WHERE ${col} = ?`, a.id), 0);
    if (used) throw new Error(`${name} is used ${count(used, "time")}. Choose another category to move them to`);
  }
  db.run(
    "UPDATE transactions SET suggested_category_id = NULL, suggestion_confidence = NULL, suggestion_reason = NULL WHERE suggested_category_id = ?",
    a.id,
  );
  db.run("DELETE FROM categories WHERE id = ?", a.id);
  return { summary: `Deleted category ${name}` };
}
