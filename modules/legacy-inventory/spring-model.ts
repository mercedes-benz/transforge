// Extracts JPA entities, Spring Data repositories, Bean Validation rules and build dependencies.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { annotationStrings, type Annotation, type JavaClass, type JavaField } from "./spring-java.ts";

export type Classes = ReadonlyMap<string, JavaClass>;
const relations = new Set(["OneToMany", "ManyToOne", "ManyToMany", "OneToOne"]);
const repositoryBases = /^(?:JpaRepository|CrudRepository|PagingAndSortingRepository|ListCrudRepository|ListPagingAndSortingRepository|Repository|ReactiveCrudRepository)$/;
export const constraintNames = new Set(["NotNull", "NotBlank", "NotEmpty", "Pattern", "Digits", "Size", "Min", "Max", "Email", "Past", "Future",
  "PastOrPresent", "FutureOrPresent", "Positive", "PositiveOrZero", "Negative", "NegativeOrZero", "DecimalMin", "DecimalMax", "AssertTrue", "AssertFalse", "Range", "Length"]);

const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
const simple = (type: string) => type.replace(/<[\s\S]*$/, "").replace(/\[\]$/, "").split(".").at(-1)!.trim();
const elementType = (type: string) => simple(/<([\s\S]*)>/.exec(type)?.[1]?.split(",").at(-1) ?? type);

/** Returns a class followed by its superclasses, nearest first. */
export function lineage(cls: JavaClass, classes: Classes) {
  const chain: JavaClass[] = [];
  for (let current: JavaClass | undefined = cls; current && !chain.includes(current); current = current.superName ? classes.get(current.superName) : undefined)
    chain.push(current);
  return chain;
}

/** Returns the persistent fields of a class including inherited ones. */
export const fieldsOf = (cls: JavaClass, classes: Classes): { owner: JavaClass; field: JavaField }[] =>
  lineage(cls, classes).flatMap(owner => owner.fields.filter(field => !field.isStatic).map(field => ({ owner, field })));

/** Describes the table mapped by each entity, its related entities and join tables. */
export function entityMappings(classes: Classes) {
  const entities = new Map<string, { cls: JavaClass; table: string; related: Set<string>; joinTables: { name: string; annotation: Annotation; file: string }[] }>();
  for (const cls of classes.values()) {
    if (!cls.annotations.some(item => item.name === "Entity")) continue;
    const table = cls.annotations.find(item => item.name === "Table");
    const name = (table && (annotationStrings(table.args, "name")[0])) ?? snake(cls.name);
    entities.set(cls.name, { cls, table: name.toUpperCase(), related: new Set(), joinTables: [] });
  }
  for (const entity of entities.values()) for (const { owner, field } of fieldsOf(entity.cls, classes)) {
    if (!field.annotations.some(item => relations.has(item.name))) continue;
    const target = elementType(field.type);
    if (entities.has(target)) entity.related.add(target);
    const join = field.annotations.find(item => item.name === "JoinTable");
    const joinName = join && annotationStrings(join.args, "name")[0];
    if (join && joinName) entity.joinTables.push({ name: joinName.toUpperCase(), annotation: join, file: owner.file });
  }
  return entities;
}

/** Returns the entity each repository interface manages. */
export function repositoryEntities(classes: Classes) {
  const repositories = new Map<string, string>();
  for (const cls of classes.values()) {
    if (cls.kind !== "interface" || !cls.interfaces.some(base => repositoryBases.test(base))) continue;
    const entity = cls.typeArgs[0] && simple(cls.typeArgs[0]);
    if (entity) repositories.set(cls.name, entity);
  }
  return repositories;
}

/** Returns Bean Validation constraints declared on the fields of a model class, with inherited fields. */
export function constraints(cls: JavaClass, classes: Classes, only?: ReadonlySet<string>) {
  return fieldsOf(cls, classes).filter(({ field }) => !only?.size || only.has(field.name)).flatMap(({ owner, field }) =>
    field.annotations.filter(item => constraintNames.has(item.name)).map(annotation => ({ owner, field: field.name, annotation })));
}

/** Returns the model class and rejected fields of a Spring `Validator` implementation. */
export function validatorRules(cls: JavaClass, source: string) {
  if (!cls.interfaces.includes("Validator")) return;
  const model = /\b(\w+)\.class\.isAssignableFrom/.exec(source)?.[1];
  if (!model) return;
  const lines = [...source.matchAll(/\brejectValue\s*\(\s*"(\w+)"/g)].map(match => ({ field: match[1]!, line: source.slice(0, match.index).split("\n").length }));
  return { model, rules: lines };
}

/** Returns third-party coordinates, written group.artifact, declared in a Maven or Gradle build file. */
export function buildDependencies(file: string, text: string) {
  const found = new Set<string>();
  if (/pom\.xml$/i.test(file)) {
    const dependencies = text.replace(/<(build|dependencyManagement)>[\s\S]*?<\/\1>/g, "");
    for (const match of dependencies.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
      const group = /<groupId>\s*([\w.-]+)\s*</.exec(match[1]!)?.[1], artifact = /<artifactId>\s*([\w.-]+)\s*</.exec(match[1]!)?.[1];
      if (group && artifact && !/<scope>\s*test\s*</.test(match[1]!)) found.add(`${group}.${artifact}`);
    }
  } else {
    for (const match of text.matchAll(/^\s*(?:implementation|api|runtimeOnly|compileOnly|developmentOnly|annotationProcessor)\s*\(?\s*["']([\w.-]+:[\w.-]+)(?::[^"']*)?["']/gm))
      found.add(match[1]!.replace(":", "."));
  }
  return [...found].sort();
}
