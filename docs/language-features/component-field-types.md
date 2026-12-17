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

In a BrighterScript project, a field's `type` can be any BrighterScript type instead, such as an interface or a typed array. That describes exactly what the field holds, so the node's fields get the same type checking as your own variables. When the XML is transpiled, the type is replaced with the standard field type that Roku understands, so nothing changes on the device.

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
- Classes, and arrays of classes
- Interfaces that declare functions, including functions inherited from a parent interface, and members typed as `function`
- Built-in objects that can't be stored in a field, such as `roDateTime`
- Unions whose types map to different field types, such as `integer or string`
- Intersections that include anything other than interfaces, such as `Profile and integer`

```xml
<field id="id" type="integer or string" />
```

```bsc-output
error unsupported-field-type: Type 'integer or string' cannot be used as a field type because it has no matching SceneGraph field type
```

A type that can't be found in the component's scope is an `invalid-field-type` error, the same as a misspelled built-in field type:

```xml
<field id="profile" type="Profiel" />
```

```bsc-output
error invalid-field-type: Invalid field type 'Profiel'
```

## Where types are looked up

A custom field type is looked up in the component's scope: the scripts in its `<script>` tags, their imports, and the scripts of any components it extends. Declare the interface in one of those files, or in a file they import.

## Plain BrightScript projects

In a project with no `.bs` files, every field `type` must be a built-in SceneGraph field type, just as Roku requires. Anything else is an `invalid-field-type` error, even if it would be valid in a BrighterScript project.

For example, in a project that only has `.brs` and `.xml` files:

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

`title` and `items` are fine, since `string` and `array` are built-in field types. The other three use BrighterScript types, which Roku wouldn't understand. A plain BrightScript project is often deployed without being transpiled, so BrighterScript won't let a type into the XML that it can't be sure will be converted.

Add one `.bs` file to the same project (even an empty one), and all three errors go away. The fields are transpiled to `assocarray`, `intarray` and `node`.

### How BrighterScript decides

There's no setting to turn this on. BrighterScript checks the files in your project, and treats it as a BrighterScript project when either of these is true:

- It has at least one BrighterScript (`.bs`) file. It can be anywhere in the project, not just in the component that uses the custom type. Type definition files (`.d.bs`) don't count, since they're never transpiled.
- [`allowBrighterScriptInBrightScript`](../tooling/bsconfig.md#allowbrighterscriptinbrightscript) is turned on, which compiles your `.brs` files as BrighterScript.

This is checked again whenever files are added or removed. In the editor, creating your first `.bs` file clears these errors right away, and deleting your last one brings them back.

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
