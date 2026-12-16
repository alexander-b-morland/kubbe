import { describe, expect, it } from "vitest";
import { NB_DISHES, NB_INGREDIENTS } from "./cookbook-nb";
import { COOKBOOK, inLanguage, needsFromCookbook, pickFromCookbook, recipeFor, ruledOut } from "./cookbook";

const first = () => 0;

describe("ruledOut", () => {
  it("reads diets and single foods from free text", () => {
    expect([...ruledOut(["Vegetarian"])].sort()).toEqual(["fish", "meat", "pork"]);
    expect([...ruledOut(["no pork please", "lactose intolerant"])].sort()).toEqual(["dairy", "pork"]);
    expect(ruledOut(["nothing, I eat everything"]).size).toBe(0);
  });
});

describe("recipeFor", () => {
  it("finds a dish however it is typed", () => {
    expect(recipeFor("tacos")?.title).toBe("Tacos");
    expect(recipeFor("taco")?.title).toBe("Tacos");
    expect(recipeFor("Pizza")?.title).toBe("Homemade pizza");
    expect(recipeFor("pancakes")?.title).toBe("Pancakes");
    expect(recipeFor("Shakshuka")?.title).toBe("Shakshuka with bread");
  });

  it("knows nothing about what is not in the cookbook", () => {
    expect(recipeFor("Bibimbap")).toBeNull();
    expect(recipeFor("ta")).toBeNull();
    expect(needsFromCookbook("Just leftovers lol")).toBeNull();
  });

  it("offers what everyone at the table can eat", () => {
    const vegetarian = [...ruledOut(["Vegetarian"])];
    expect(recipeFor("bolognese", vegetarian)?.title).toBe("Lentil bolognese");
    expect(recipeFor("Tacos", vegetarian)?.title).toBe("Bean tacos");
    expect(recipeFor("Lasagne", vegetarian)).toBeNull();
  });
});

describe("pickFromCookbook", () => {
  it("picks the number asked for, all different", () => {
    const picked = pickFromCookbook([], [], 3);
    expect(picked).toHaveLength(3);
    expect(new Set(picked.map((dish) => dish.title)).size).toBe(3);
  });

  it("only picks what everyone can eat", () => {
    const vegan = new Set(COOKBOOK.filter((recipe) => recipe.contains.every((kind) => kind === "gluten" || kind === "nuts")).map((recipe) => recipe.title));
    for (let run = 0; run < 20; run++) {
      for (const dish of pickFromCookbook(["vegan"], [], 3)) expect(vegan.has(dish.title)).toBe(true);
    }
  });

  it("skips what was cooked recently", () => {
    const [dish] = pickFromCookbook([], [COOKBOOK[0].title.toUpperCase()], 1, first);
    expect(dish.title).toBe(COOKBOOK[1].title);
  });

  it("repeats rather than coming back empty", () => {
    const everything = COOKBOOK.map((recipe) => recipe.title);
    expect(pickFromCookbook([], everything, 3)).toHaveLength(3);
  });

  it("has enough for a flat that eats neither meat, fish, dairy, egg nor gluten", () => {
    expect(pickFromCookbook(["vegan", "gluten"], [], 3)).toHaveLength(3);
  });

  it("every recipe is something to shop for", () => {
    for (const recipe of COOKBOOK) {
      expect(recipe.title.length).toBeLessThanOrEqual(60);
      expect(recipe.ingredients.length).toBeGreaterThanOrEqual(4);
    }
  });
});

describe("the Norwegian cookbook", () => {
  // Names that are the same word in Norwegian shops.
  const same = new Set([
    "Avocado", "Bacon", "Chili", "Couscous", "Dill", "Falafel", "Feta", "Halloumi", "Hummus", "Ketchup", "Lime",
    "Mozzarella", "Oregano", "Parmesan", "Pasta", "Pesto", "Salsa", "Spaghetti", "Tzatziki", "Wraps",
  ].filter((word) => NB_INGREDIENTS[word] === word));

  it("names every dish", () => {
    for (const recipe of COOKBOOK) expect(NB_DISHES[recipe.title], recipe.title).toBeTruthy();
  });

  it("names every ingredient", () => {
    for (const recipe of COOKBOOK) for (const name of recipe.ingredients) expect(NB_INGREDIENTS[name], name).toBeTruthy();
  });

  it("translates everything except the words that are the same", () => {
    for (const recipe of COOKBOOK) {
      const idea = inLanguage(recipe, "nb");
      idea.ingredients.forEach((name, index) => {
        const english = recipe.ingredients[index];
        if (name === english) expect(same.has(english), `${english} is still English`).toBe(true);
      });
    }
  });

  it("only allows a short list of identical names", () => {
    const identical = Object.keys(NB_INGREDIENTS).filter((name) => NB_INGREDIENTS[name] === name);
    expect(identical.every((name) => same.has(name))).toBe(true);
  });

  it("leaves English as it is", () => {
    const idea = { title: "Tacos", ingredients: ["Sour cream"] };
    expect(inLanguage(idea, "en")).toBe(idea);
    expect(inLanguage(idea, "nb")).toEqual({ title: "Taco", ingredients: ["Rømme"] });
  });

  it("finds a dish by either name", () => {
    expect(recipeFor("taco")?.title).toBe("Tacos");
    expect(recipeFor("Fiskesuppe")?.title).toBe("Fish soup");
    expect(recipeFor("linsebolognese")?.title).toBe("Lentil bolognese");
  });
});
