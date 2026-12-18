# Interfaces

Interfaces are a way to describe properties and methods on an object. Unlike [classes](classes.md), they only exist at compile time: they're used for type checking, and are removed from the transpiled code.

## Basic usage

Interfaces can have both properties and methods.

```BrighterScript
interface Person
    name as string
    function getName() as string
end interface

sub test(bob as Person)
    print bob.name, bob.getName()
end sub
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript
sub test(bob as dynamic)
    print bob.name, bob.getName()
end sub
```

</details>

## Use in functions

Interfaces can be used as function parameter types and return types. These types will be converted into `dynamic` when the project is transpiled.

```brighterscript
interface Dog
    name as string
    function walk()
end interface

sub walkThePuppy(puppy as Dog) as Dog
    puppy.walk()
    return puppy
end sub
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript
sub walkThePuppy(puppy as dynamic) as dynamic
    puppy.walk()
    return puppy
end sub
```

</details>

## Namespaces

Interfaces can also be defined inside namespaces

```BrighterScript
namespace humanoids
    interface Person
        name as string
        function getName() as string
    end interface
end namespace

sub test(bob as humanoids.Person)
    print bob.name, bob.getName()
end sub
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript
sub test(bob as dynamic)
    print bob.name, bob.getName()
end sub
```

</details>

## Advanced types

Interface member types can be defined as any valid BrighterScript type, and even reference themselves.

```brighterscript
interface Dog
    owner as Human
end interface

interface Human
    pet as Dog
    mother as Human
end interface
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript

```

</details>

</details>

## Methods

Interfaces can describe complex methods as well

```brighterscript
interface Dog
    sub barkAt(nemesis as Cat)
end interface
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript

```

</details>

## Optional members

Interfaces can include optional members. Optional members are denoted with the keyword `optional` before the name of fields, or before the `function` or `sub` keyword for methods. Interfaces with optional members will not incur a validation diagnostic if an object that is missing that member is passed to it, yet optional members will be included in completion results, and if referenced, they are inferred to be their declared type.

```brighterscript
interface Video
    url as string
    length as float
    optional subtitleUrl as string
    optional rating as string
    optional genres as string[]
end interface
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript

```

</details>

## Inline Interfaces

Interfaces can be declared inline in any type expression. This provides a quick way to declare the members of an object without having to specify the name of the object or interface.

```brighterscript

function getId(obj as {id as string}) as string
    return obj.id ' obj.id must exist, and it must be a string
end function

```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript
function getId(obj as dynamic) as string
    return obj.id ' obj.id must exist, and it must be a string
end function
```

</details>

## Index signatures

An index signature describes the type of any member that an interface does not declare by name. It is written as `[keyName as string] as ValueType` on its own line in an interface body. The key name is only a label.

```brighterscript
interface Scores
    [playerName as string] as integer
end interface

sub show(scores as Scores)
    print scores.alice ' scores.alice is an integer
    scores.bob = 10 ' ok
    scores.bob = "ten" ' error: Type 'string' is not compatible with type 'integer'
end sub
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```BrightScript
sub show(scores as dynamic)
    print scores.alice ' scores.alice is an integer
    scores.bob = 10 ' ok
    scores.bob = "ten" ' error: Type 'string' is not compatible with type 'integer'
end sub
```

</details>

Index signatures can also be used in inline interfaces:

```brighterscript
sub show(scores as { [playerName as string] as integer })
    print scores.alice
end sub
```

These checks happen at compile time only. Inline types become `dynamic` in the transpiled code.

### Rules

- An interface or inline type can have at most one index signature.
- The value type is required, and `optional` is not allowed on a signature.
- The key type must resolve to `string` (an alias of `string` is fine), because associative array keys are always strings.
- Bracket access such as `scores[name]` is still `dynamic`. Only dot access to undeclared members uses the value type.

### Declared members

Members that the interface declares keep their own type. Every declared member must be compatible with the value type, including members inherited from a parent interface. Built-in members, such as those from `extends roAssociativeArray`, are exempt.

```brighterscript
interface Movies
    [movieId as string] as string
    id as integer ' error: Member 'id' of type 'integer' is not compatible with index signature type 'string'
end interface
```

Widen the value type so that every declared member fits:

```brighterscript
interface Movies
    [movieId as string] as string or integer
    id as integer ' ok
end interface
```

### Inheritance

An interface can extend a named interface, an inline interface type, a built-in interface (such as `roAssociativeArray`, `roArray` or `roSGNode`), or a type alias that resolves to one of those. Anything else (primitives, `object`, `function`, `void`, enums, unions, arrays, classes, or an alias of any of these) is an error.

A child interface inherits the index signature of its parent. If the child declares its own signature, it must be compatible with the inherited one.

```brighterscript
interface Scores
    [playerName as string] as integer
end interface

interface TeamScores extends Scores
    teamName as string ' error: Member 'teamName' of type 'string' is not compatible with index signature type 'integer'
end interface
```

The signature is also inherited from an inline interface parent, or from a type alias of one:

```brighterscript
type Counts = { [name as string] as integer }

interface TeamCounts extends Counts
    teamName as string ' error: Member 'teamName' of type 'string' is not compatible with index signature type 'integer'
end interface

interface PlayerCounts extends { [name as string] as integer }
    playerName as string ' error: Member 'playerName' of type 'string' is not compatible with index signature type 'integer'
end interface
```

#### Extending dynamic

`dynamic` is the one other parent allowed. It is the same as declaring `[key as string] as dynamic`: declared members keep their types, and any other name resolves to `dynamic`.

```brighterscript
interface Settings extends dynamic
    name as string
end interface

' is the same as
interface Settings
    [key as string] as dynamic
    name as string
end interface
```

A child of `Settings` inherits the signature, and may declare its own compatible signature. Only the `dynamic` keyword itself works as a parent: a type alias of `dynamic` (`type Config = dynamic`) is an error, because it is not an interface type.

### Assignability

When a type with an index signature is expected, the value must either have a compatible index signature, or be a value whose members can be checked:

- Associative array literals, inline interface types and nodes: every member the expected type does not declare must fit the value type. Built-in node members are ignored.
- Named interfaces and classes: must have an index signature (declared or inherited), as in TypeScript. Only the signature value types are compared. A named interface or class without one is rejected even when all its members would fit.
- `object` and `roAssociativeArray` values are accepted.
- If the expected value type is `dynamic`, any named interface or class instance is accepted.

```brighterscript
sub show(scores as { [playerName as string] as integer })
end sub

sub test()
    show({ alice: 1, bob: 2 }) ' ok
    show({ alice: 1, extra: "two" }) ' error: member "extra" should be 'integer' but is 'string'
end sub
```

Values that are not associative-array-like, such as strings, numbers, booleans, functions and arrays, are rejected.

### Intersections

In an [intersection type](intersection-types.md), reading a member declared on one side uses that side's type, even if the other side has an index signature. When assigning a value to an intersection, the value must satisfy both sides, so a member has to fit its declared type and the other side's value type.

```brighterscript
sub test(value as { [key as string] as string } and { count as integer })
    print value.count ' integer, not string
    print value.name ' string
end sub
```
