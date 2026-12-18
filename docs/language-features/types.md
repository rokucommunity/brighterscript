# Types

BrightScript already lets you declare the types of function parameters and return values, and Roku checks them when your code runs. BrighterScript builds on that. You can use your own classes, interfaces and enums as types, along with the names of Roku's built-in components, and the compiler checks your code against those types before it ever reaches a device. When you build, each type is converted to one that the Roku runtime understands.

## Using your own types

In `.bs` files, you can use the name of a [class](classes.md), [interface](interfaces.md) or [enum](enums.md) anywhere you can use a built-in type. Here, `streamQuality` is typed as an enum, and the function returns an object described by an interface:

```brighterscript
function createStream(url as string, streamQuality as Quality) as VideoStream
    return {
        url: url
        quality: streamQuality
    }
end function

enum Quality
    sd = "sd"
    hd = "hd"
end enum

interface VideoStream
    url as string
    quality as Quality
end interface
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
function createStream(url as string, streamQuality as dynamic) as dynamic
    return {
        url: url
        quality: streamQuality
    }
end function
```

</details>

The device only knows BrightScript's built-in types. Built-in types like `string` are left as they are, and `Quality` and `VideoStream` become `dynamic`. Before transpiling, the compiler uses the original types to check your code, as described in [What the compiler checks](#what-the-compiler-checks).

BrightScript names aren't case-sensitive, so a parameter or variable can't share a name with a type. A parameter named `quality` would hide the `Quality` enum in that function.

Types declared inside a [namespace](namespaces.md) are referenced by their full name:

```brighterscript
namespace catalog
    class Movie
        title as string
    end class
end namespace

sub printTitle(movie as catalog.Movie)
    print movie.title
end sub
```

## Built-in types

These types are part of BrightScript itself. They work in both `.brs` and `.bs` files, and they are left unchanged in the transpiled code, so the device checks them at runtime.

| Type | Description |
|---|---|
| `boolean` | `true` or `false` |
| `integer` | A 32-bit whole number |
| `longinteger` | A 64-bit whole number |
| `float` | A single-precision decimal number |
| `double` | A double-precision decimal number |
| `string` | Text |
| `object` | Any BrightScript object, such as an associative array, array or node |
| `function` | A reference to a function |
| `dynamic` | Any value |
| `void` | No value. Only valid as a return type |

## Roku component types

You can also use the name of any built-in Roku component or interface as a type, such as `roAssociativeArray`, `roSGNode`, `roDateTime` or `ifArray`. Roku's SceneGraph node types work as well, by adding the `roSGNode` prefix to the node's name:

```brighterscript
sub populateList(list as roSGNodeLabelList, items as roArray)
    content = createObject("roSGNode", "ContentNode")
    for each item in items
        content.createChild("ContentNode").title = item
    end for
    list.content = content
end sub
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
sub populateList(list as dynamic, items as dynamic)
    content = createObject("roSGNode", "ContentNode")
    for each item in items
        content.createChild("ContentNode").title = item
    end for
    list.content = content
end sub
```

</details>

Like your own types, these become `dynamic` in the transpiled code. The compiler knows the fields and methods of each one, so it can check how you use them, and your editor can show completions for them.

## Class fields and interface members

Class fields and interface members use the same `as` syntax:

```brighterscript
class Episode
    title as string
    seasonNumber as integer
    durationInSeconds as integer = 0
    series as Series
end class

interface Series
    title as string
    optional rating as string
end interface
```

Interfaces only exist at compile time and are removed from the transpiled code. The types of class fields are removed too. Each field is initialized to its default value, or to `invalid` if it doesn't have one. See [Classes](classes.md#property-initialization) for details.

## More type syntax

Beyond single type names, BrighterScript has syntax for describing more complex types:

| Syntax | Example | Transpiled code | Learn more |
|---|---|---|---|
| Typed arrays | `titles as string[]` | `dynamic` | [Typed arrays](typed-arrays.md) |
| Union types | `id as string or integer` | `dynamic` | [Union types](union-types.md) |
| Intersection types | `item as HasId and HasUrl` | `dynamic` | [Intersection types](intersection-types.md) |
| Inline interfaces | `options as { name as string }` | `dynamic` | [Inline interfaces](interfaces.md#inline-interfaces) |
| Function types | `onDone as function(success as boolean) as void` | `Function` | [Function types](function-types.md) |
| Type statements | `type Id = string or integer` | Statement removed. Uses become the named type if it's built-in, otherwise `dynamic` | [Type statements](type-statements.md) |
| Typed variables | `count as integer = 0` | Type removed | [Assignments](assignments.md) |
| Typed `for each` variables | `for each width as integer in widths` | Type removed | [For each loop variables](assignments.md#for-each-loop-variables) |
| Inline typecasts | `(node as roSGNode).id` | Cast removed | [Inline typecasts](typecasts.md#inline-typecasts) |
| Typecast statements | `typecast m as WidgetScope` | Commented out | [Typecast statements](typecasts.md#typecast-statements) |
| Component field types | `<field id="profile" type="Profile" />` | The matching SceneGraph field type, such as `assocarray` | [Component field types](component-field-types.md) |

## What the compiler checks

The compiler infers the type of every expression, and checks it against the types you declare. These are the most common checks.

**Every type name refers to something that exists.** A misspelled or missing type is reported where you wrote it:

```brighterscript
sub play(item as MediaItme)
end sub
```

```bsc-output
error cannot-find-name: Cannot find name 'MediaItme'
```

The same check applies to return types, class field types and interface member types. The type must be a built-in type, a Roku component, or a class, interface or enum that the file can see. A type declared in another file is available when that file is part of the same scope, through an [import](imports.md) or a `<script>` tag, the same way functions are.

**Arguments match the parameter types.** Passing a value of the wrong type is an error:

```brighterscript
sub setVolume(level as integer)
end sub

sub main()
    setVolume("loud")
end sub
```

```bsc-output
error argument-type-mismatch: Argument of type 'string' is not compatible with parameter of type 'integer'
```

Calling a function with too few or too many arguments is an error too (`incorrect-argument-count`). Optional parameters, the ones with default values, can be left out.

**Members exist on the type.** Accessing a field or method that a class or interface doesn't have is an error. Unknown fields on SceneGraph nodes are allowed by default, since fields can be added at runtime. Turn on [`strictNodeMembers`](../tooling/bsconfig.md#strictnodemembers) to report those too:

```brighterscript
class Movie
    title as string
end class

sub printTitle(video as Movie)
    print video.titel
end sub
```

```bsc-output
error cannot-find-name: Cannot find name 'titel' for type 'Movie'
```

**Return statements match the return type.** A `sub`, or a function declared `as void`, can't return a value. A function with any other declared return type must return one, of a compatible type:

```brighterscript
function getTitle() as string
    return
end function
```

```bsc-output
error missing-return-value: Non-void function must return a value
```

**Overridden fields keep a compatible type.** If a child class declares a field that is already declared in a parent class, its type must be assignable to the parent's type:

```brighterscript
class Animal
    name as string
end class

class Dog extends Animal
    name as integer
end class
```

```bsc-output
error field-inheritance-mismatch: Field 'name' in class 'Dog' is not assignable to the same field in base class 'Animal'. Type 'integer' is not assignable to type 'string'.
```

## Types in the transpiled code

Here's what each kind of type becomes when your code is transpiled:

| You write | Transpiled code |
|---|---|
| A built-in type, such as `integer` or `string` | Unchanged |
| A class, interface or enum | `dynamic` |
| A Roku component, such as `roAssociativeArray` | `dynamic` |
| A class field or interface member type | Removed |

For the other type syntax, see [More type syntax](#more-type-syntax).

If you want to remove every parameter and return type from the transpiled code, set [`removeParameterTypes`](../tooling/bsconfig.md#removeparametertypes) to `true` in your `bsconfig.json`.
