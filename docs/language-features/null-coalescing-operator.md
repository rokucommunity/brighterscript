# Null-Coalescing Operator
The null-coalescing operator (`??`) evaluates and returns the value of the left-hand expression if it does not evaluate to `invalid`; otherwise it evaluates and returns the value of the right-hand expression. If the left-hand expression is returned, the right-hand expression is not evaluated. For conditions other than `invalid`, see the [ternary operator](ternary-operator.md).

## Basic usage
```brighterscript
value = someVariable ?? someDefault
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
value = someVariable
if value = invalid then
    value = someDefault
end if
```

</details>

## Transpile targets
BrightScript has no native null-coalescing operator, so BrighterScript picks one of three transpile targets for each `??` expression, based on where the expression is used and what the operands contain.

| `??` is the entire value of an assignment or `return`? | Operands contain a call, dotted get, indexed get, callfunc or xml attribute get? | Transpile target |
|---|---|---|
| Yes | (either) | [`if` statement](#if-statement) |
| No | No | [`bslib_coalesce()` call](#simple) |
| No | Yes | [Scope capturing function](#scope-capturing) |

### If statement
When the `??` expression (optionally wrapped in parentheses) is the entire right-hand side of an assignment (`x = ...`), a dotted set (`m.x = ...`), an indexed set (`x[0] = ...`), an augmented assignment (`x += ...`) or a `return` statement, BrighterScript transpiles it to a plain `if` statement. It needs no function call, and it is used whether the operands are simple or not. The consequent is evaluated exactly once, and the alternate is only evaluated when the consequent is `invalid`, so operands with side effects (a function call, callfunc (`@.`), dotted get (`a.b`), indexed get (`a[0]`) or xml attribute get (`a@b`)) are safe.

```brighterscript
name = userA.name ?? userB.name
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
name = userA.name
if name = invalid then
    name = userB.name
end if
```

</details>

#### Temporary variable
The result is assigned directly to the target only when the target is a plain local variable that the alternate does not reference. Otherwise BrighterScript evaluates into a `__bsc_tmp_coalesce` local first and assigns the target once at the end. This applies when:
- the target is a dotted set, indexed set or augmented assignment, so the target is only written once (node field observers fire once, and `+=` is applied once)
- the `??` is the value of a `return` statement
- the alternate reads the variable being assigned (e.g. `name = userA.name ?? name`), since assigning the consequent first would clobber it

```brighterscript
m.name = userA.name ?? userB.name
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
__bsc_tmp_coalesce = userA.name
if __bsc_tmp_coalesce = invalid then
    __bsc_tmp_coalesce = userB.name
end if
m.name = __bsc_tmp_coalesce
```

</details>

This matters most for SceneGraph node fields. Writing `m.top.title` directly and then overwriting it with the fallback would fire any `observeField` callbacks twice, the first time with `invalid`. Going through the temp variable writes the field exactly once.
```brighterscript
m.top.title = m.content.title ?? getDefaultTitle(m.top.id)
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
__bsc_tmp_coalesce = m.content.title
if __bsc_tmp_coalesce = invalid then
    __bsc_tmp_coalesce = getDefaultTitle(m.top.id)
end if
m.top.title = __bsc_tmp_coalesce
```

</details>

#### Return statements
```brighterscript
function getName(user)
    return user.name ?? "anonymous"
end function
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
function getName(user)
    __bsc_tmp_coalesce = user.name
    if __bsc_tmp_coalesce = invalid then
        __bsc_tmp_coalesce = "anonymous"
    end if
    return __bsc_tmp_coalesce
end function
```

</details>

#### Chaining
Chained `??` expressions nest the fallbacks, so each alternate is only evaluated if everything before it was `invalid`.
```brighterscript
name = userA.name ?? userB.name ?? "anonymous"
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
name = userA.name
if name = invalid then
    name = userB.name
    if name = invalid then
        name = "anonymous"
    end if
end if
```

</details>

### Simple
When the `??` expression is used inline (a function argument, `print`, an `if` condition, part of a larger expression, etc.), it can't be turned into statements. If both operands consist only of variables, literals and operators, evaluating them has no side effects and can't crash or cause a rendezvous, so BrighterScript evaluates both up front and passes them to `bslib_coalesce()`.
```brighterscript
print createdUserId ?? -1
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
print bslib_coalesce(createdUserId, -1)
```

</details>

### Scope capturing
When the `??` expression is used inline and either operand contains a function call, callfunc, dotted get, indexed get or xml attribute get, it can't be passed to `bslib_coalesce()`, which evaluates both sides up front. Instead, BrighterScript creates an immediately-invoked function expression that captures all of the referenced local variables as parameters. This guarantees the consequent is evaluated exactly once and the alternate is only evaluated when the consequent is `invalid`.

```brighterscript
print userA.name ?? userB.name
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
print (function(userA, userB)
        __bsConsequent = userA.name
        if __bsConsequent <> invalid then
            return __bsConsequent
        else
            return userB.name
        end if
    end function)(userA, userB)
```

</details>

### Nested expressions
Each `??` expression picks its own transpile target, so they can be mixed. Here the inner `??` is a function argument (scope capturing), while the outer `??` is the entire value of the assignment (`if` statement).
```brighterscript
user = getUser(userId ?? globalSettings.defaultUserId) ?? getDefaultUser()
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
user = getUser((function(globalSettings, userId)
        __bsConsequent = userId
        if __bsConsequent <> invalid then
            return __bsConsequent
        else
            return globalSettings.defaultUserId
        end if
    end function)(globalSettings, userId))
if user = invalid then
    user = getDefaultUser()
end if
```

</details>

## Library functions
The following bslib library functions are called in the transpiled code
```brightscript
function bslib_coalesce(consequent, alternate)
    if consequent <> invalid then
        return consequent
    else
        return alternate
    end if
end function
```
