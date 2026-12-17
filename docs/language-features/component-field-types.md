# Component Field Types

In a BrighterScript project, the `type` of a `<field>` in a component's `<interface>` can be any BrighterScript type, not just the built-in SceneGraph field types. You get the same type checking on the node's fields that you get on your own variables, and the type is transpiled to the SceneGraph field type that Roku understands.

**pkg:/components/ProfileCard.xml**

```xml
<?xml version="1.0" encoding="utf-8" ?>
<component name="ProfileCard" extends="Group">
    <script uri="ProfileCard.bs" />
    <interface>
        <field id="profile" type="Profile" />
        <field id="friends" type="Profile[]" />
        <field id="scores" type="integer[]" />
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

Any code that has a `roSGNodeProfileCard` now knows the types of its fields:

```BrighterScript
sub showCard(card as roSGNodeProfileCard)
    print card.profile.name        ' string
    print card.friends[0].age      ' integer
    print card.profile.nickname    ' error: Cannot find name 'nickname' for type 'Profile'
end sub
```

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
        <field id="profile" type="assocarray" />
        <field id="friends" type="array" />
        <field id="scores" type="intarray" />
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

## BrighterScript projects only

Roku only understands the built-in SceneGraph field types, so a custom field type has to be transpiled before it reaches the device. Plain BrightScript projects are often deployed without being transpiled, so BrighterScript only allows custom field types in BrighterScript projects.

There's no setting for this. BrighterScript decides automatically, based on the files in your project. A project counts as a BrighterScript project when either of these is true:

- It has at least one BrighterScript (`.bs`) file. It can be anywhere in the project, not just in the component that uses the custom type. Type definition files (`.d.bs`) don't count, since they're never transpiled.
- [`allowBrighterScriptInBrightScript`](../tooling/bsconfig.md#allowbrighterscriptinbrightscript) is turned on, which compiles your `.brs` files as BrighterScript.

Otherwise, any field type other than a built-in SceneGraph field type is an `invalid-field-type` error, just as it was before custom field types existed:

```xml
<field id="profile" type="{ name as string }" />
```

```bsc-output
error invalid-field-type: Invalid field type '{ name as string }'
```

The check runs again whenever files are added or removed. In the editor, creating your first `.bs` file clears these errors right away, and deleting your last one brings them back.

To start using custom field types in a BrightScript project, add a `.bs` file (renaming an existing `.brs` file is enough) or turn on `allowBrighterScriptInBrightScript`.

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
