# Component Field Types

A SceneGraph component declares its public fields in the `<interface>` of its XML file. Each `<field>` has a `type`, which tells Roku what kind of value the field holds.

## Standard field types

Roku has a fixed list of [field types](https://developer.roku.com/docs/references/scenegraph/xml-elements/interface.md#attributes), such as `string`, `integer`, `float`, `boolean`, `assocarray`, `array`, `node`, and arrays like `intarray` and `stringarray`:

**pkg:/components/ProfileCard.xml**

```xml
<?xml version="1.0" encoding="utf-8" ?>
<component name="ProfileCard" extends="Group">
    <interface>
        <field id="title" type="string" />
        <field id="scores" type="intarray" />
        <field id="profile" type="assocarray" />
    </interface>
</component>
```

BrighterScript reads these fields and adds them to the component's type, which is `roSGNode` followed by the component's name (`roSGNodeProfileCard` in this example). Any code that has a `roSGNodeProfileCard` knows that `title` is a `string` and `scores` is an `integer[]`, and gets completions and type checking for them. For example, `card.scores[0] + card.title` is an error, since you can't add an `integer` and a `string`.

The catch is that a standard field type only says what *kind* of value a field holds, not what's inside it. An `assocarray` could hold anything, so BrighterScript can't check how you use it:

```BrighterScript
sub showCard(card as roSGNodeProfileCard)
    print card.profile.name    ' no error
    print card.profile.nmae    ' no error either: BrighterScript doesn't know what `profile` contains
end sub
```

## BrighterScript field types

In a [BrighterScript project](#when-you-can-use-brighterscript-field-types), a field's `type` can be any BrighterScript type instead, such as an interface or a typed array. That describes exactly what the field holds, so the node's fields get the same type checking as your own variables. When the XML is transpiled, the type is replaced with the standard field type that Roku understands, so nothing changes on the device.

Here's the same component, with a `Profile` interface describing what `profile` holds, and a new `friends` field that holds a list of profiles:

**pkg:/components/ProfileCard.xml**

```xml
<?xml version="1.0" encoding="utf-8" ?>
<component name="ProfileCard" extends="Group">
    <script uri="ProfileCard.bs" />
    <interface>
        <field id="title" type="string" />
        <field id="scores" type="integer[]" />
        <field id="profile" type="Profile" />
        <field id="friends" type="Profile[]" />
    </interface>
</component>
```

**pkg:/components/ProfileCard.bs**

```BrighterScript
interface Profile
    name as string
    age as integer
end interface
```

Now BrighterScript knows what's inside the fields, and catches the typo:

```BrighterScript
sub showCard(card as roSGNodeProfileCard)
    print card.profile.name     ' string
    print card.friends[0].age   ' integer
    print card.profile.nmae     ' error: Cannot find name 'nmae' for type 'Profile'
end sub
```

You also get completions for `profile`'s members in your editor, and hovering over `card.profile` shows its type.

This works in any scope, even one that can't see the `Profile` interface itself. The field type is looked up in the scope of the component that declares the field.

## What you can use

You can use the type syntax you'd use anywhere else in BrighterScript:

| Field type | Example | Transpiled to |
|---|---|---|
| Interfaces | `Profile`, `Alpha.Settings` | `assocarray` |
| Inline interfaces | `{ id as string, count as integer }` | `assocarray` |
| Interfaces with [index signatures](interfaces.md#index-signatures) | `{ [name as string] as integer }` | `assocarray` |
| Intersections of interfaces | `HasId and { name as string }` | `assocarray` |
| Interfaces that extend `roSGNode` (or any `roSGNode...` type) | `interface CustomNode extends roSGNode` | `node` |
| SceneGraph node types | `roSGNodeLabel` | `node` |
| Enums | `Direction` | The enum's underlying type, such as `string` or `integer` |
| Type statements | `type UserId = string` | The type it stands for |
| Built-in boxed types | `roInt`, `roString`, `roAssociativeArray`, `roArray` | `integer`, `string`, `assocarray`, `array` |
| Typed arrays | `integer[]`, `float[]`, `boolean[]`, `string[]` | `intarray`, `floatarray`, `boolarray`, `stringarray` |
| Arrays of nodes | `roSGNodeLabel[]` | `nodearray` |
| Other arrays | `Profile[]` | `array` |
| Unions that map to the same field type | `Profile or roAssociativeArray` | `assocarray` |

The built-in SceneGraph field types (`string`, `integer`, `assocarray`, `node`, etc.) work as they always have and are left unchanged.

<details>
  <summary>View the transpiled XML for the example above</summary>

```xml
<?xml version="1.0" encoding="utf-8" ?>
<component name="ProfileCard" extends="Group">
    <script uri="ProfileCard.brs" type="text/brightscript" />
    <script type="text/brightscript" uri="pkg:/source/bslib.brs" />
    <interface>
        <field id="title" type="string" />
        <field id="scores" type="intarray" />
        <field id="profile" type="assocarray" />
        <field id="friends" type="array" />
    </interface>
</component>
```

</details>

## What you can't use

A field has to be stored as one of the SceneGraph field types, so types that don't have one are an error (`unsupported-field-type`):

- `double`, since there is no `double` field type
- Classes, and anything that holds a class (see [below](#functions-and-classes-inside-a-field))
- Functions, and anything that holds a function, such as an interface that declares a function, a member typed as `function`, or an index signature whose values are functions (`[name as string] as function`)
- Built-in objects that can't be stored in a field, such as `roDateTime`
- Built-in `if*` interfaces, such as `ifAssociativeArray`, and interfaces that extend them. These only describe methods, which several kinds of value share (both `roAssociativeArray` and `roSGNode` are `ifAssociativeArray`). Use the concrete type instead, such as `roAssociativeArray`
- Unions whose types map to different field types, such as `integer or string`
- Intersections that include anything other than interfaces, such as `Profile and integer`

```xml
<field id="id" type="integer or string" />
```

```bsc-output
error unsupported-field-type: Type 'integer or string' cannot be used as a field type because it has no matching SceneGraph field type
```

### Functions and classes inside a field

Functions and classes can't be stored in a node field, however deep inside the value they are. BrighterScript checks the whole type: members, members of members, array items, index signature values, the parts of unions and intersections, and members inherited from a parent interface. The error says where it found the function or class:

```BrighterScript
interface Handlers
    function onSelect()
end interface

interface Settings
    name as string
    handlers as Handlers
end interface
```

```xml
<field id="settings" type="Settings" />
```

```bsc-output
error unsupported-field-type: Type 'Settings' cannot be used as a field type because 'settings.handlers.onSelect' is a function, and functions cannot be stored in a node field
```

Members that only *might* hold a function, like `dynamic` or `object`, are allowed. Nodes, built-in objects like `roAssociativeArray`, and types that refer to themselves (like a `Tree` with `children as Tree[]`) are fine too.

### Types that can't be found

A type that can't be found in the component's scope is an `invalid-field-type` error, the same as a misspelled built-in field type:

```xml
<field id="profile" type="Profiel" />
```

```bsc-output
error invalid-field-type: Invalid field type 'Profiel'
```

## Where types are looked up

A custom field type is looked up in the component's scope: the scripts in its `<script>` tags, their imports, and the scripts of any components it extends. Declare the interface in one of those files, or in a file they import.

## When you can use BrighterScript field types

Roku only understands the standard field types, so BrighterScript field types have to be transpiled before they reach the device. BrighterScript only allows them when it knows your project is transpiled:

| Your project | BrighterScript field types |
|---|---|
| Has at least one `.bs` file, anywhere | ✅ Allowed |
| Has no `.bs` files | ❌ `invalid-field-type` error |

Type definition files (`.d.bs`) don't count, because they're never transpiled. A project with only `.brs` and `.d.bs` files is treated as a plain BrightScript project, and adding a `.d.bs` file doesn't change anything.

There's no setting for this. BrighterScript looks at your files, and checks again whenever one is added or removed.

**To turn it on** in a project with no `.bs` files, do one of these:

- Add a `.bs` file (not a `.d.bs` file). An empty one is enough, or rename one of your `.brs` files.
- Turn on [`allowBrighterScriptInBrightScript`](../tooling/bsconfig.md#allowbrighterscriptinbrightscript), which compiles your `.brs` files as BrighterScript.

Either way, make sure you deploy BrighterScript's output, not your source files, or the device will get field types it doesn't understand.

**To turn it off**, there's no switch. In a BrighterScript project, fields that use standard field types work exactly as before, so you only opt in by writing a BrighterScript type.

### Example

In a project that only has `.brs` and `.xml` files:

**pkg:/components/Widget.xml**

```xml
<?xml version="1.0" encoding="utf-8" ?>
<component name="Widget" extends="Group">
    <script uri="Widget.brs" />
    <interface>
        <field id="title" type="string" />
        <field id="items" type="array" />
        <field id="profile" type="{ name as string }" />
        <field id="scores" type="integer[]" />
        <field id="label" type="roSGNodeLabel" />
    </interface>
</component>
```

```bsc-output
error invalid-field-type: Invalid field type '{ name as string }'
error invalid-field-type: Invalid field type 'integer[]'
error invalid-field-type: Invalid field type 'roSGNodeLabel'
```

`title` and `items` use standard field types, so they're fine. Add one `.bs` file to the same project and the other three errors go away. The fields are transpiled to `assocarray`, `intarray` and `node`.

## Completions

Your editor suggests field types as you type the `type` of a `<field>`. What it suggests depends on your project:

| Your project | Suggestions |
|---|---|
| BrightScript (no `.bs` files) | Only the [standard field types](#standard-field-types) (`string`, `assocarray`, `node`, `intarray`, etc.). Nothing else is allowed there, so nothing else is suggested |
| BrighterScript | The standard field types, plus the types the component can see (see below) |

In a BrighterScript project, the suggestions come from the [same scope the field type is checked in](#where-types-are-looked-up): the component's `<script>` files, everything they import, and the scripts of the components it extends. Types declared in some other component's scripts aren't suggested, since they'd be an `invalid-field-type` error here.

Only types you can actually use are suggested, so classes, interfaces with functions in them, and `double` are left out. SceneGraph node types (`roSGNodeLabel`) are suggested, but other built-in types (`roDateTime`, `ifAssociativeArray`) aren't.

Typing `.` after a namespace suggests what's inside it:

```xml
<field id="settings" type="Alpha.|" />
```

```text
Settings   (interface)
Inner      (namespace)
```

### Examples

A BrightScript project:

```xml
<field id="profile" type="|" />
```

```text
array  assocarray  boolarray  boolean  color  colorarray  float  floatarray  int  integer ...
```

A BrighterScript project where `ProfileCard.bs` declares `Profile` and imports `lib.bs`, which declares `Imported`, and some other component declares `OtherOnly`:

```xml
<field id="profile" type="|" />
```

```text
array  assocarray ... string ...      (standard field types)
Imported  Profile                     (types this component can see)
roSGNodeLabel  roSGNodeGroup ...      (SceneGraph nodes)
```

`OtherOnly` isn't suggested because `ProfileCard` doesn't import it.

Completions work anywhere in the type, so `Profile[] or Im|` suggests `Imported`.

## Associative array fields are copies

Reading an associative array field from a node returns a copy, so assigning to one of its members has no effect on the node. This includes fields with an interface type, since they're stored as `assocarray`:

```BrighterScript
sub rename(card as roSGNodeProfileCard)
    card.profile.name = "Bob"   ' warning: Assignment has no effect
end sub
```

Read the field into a local variable, change it, then assign it back:

```BrighterScript
sub rename(card as roSGNodeProfileCard)
    profile = card.profile
    profile.name = "Bob"
    card.profile = profile
end sub
```
