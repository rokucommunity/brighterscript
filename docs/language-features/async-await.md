# Async/Await
Async functions let you write code that waits on promises as if it ran top to bottom, instead of nesting callbacks. BrighterScript converts them into promise chains that use the [@rokucommunity/promises](https://github.com/rokucommunity/promises) library.

## Basic usage
Mark a function with `async`, then use `await` to wait for a promise to finish. `await` gives you the promise's value, or throws if the promise was rejected.

```brighterscript
async function getAuthToken()
    try
        username = await getUsernameAsync()
        password = await promptForPassword(username)
        authToken = await requestAuthToken(username, password)
        return authToken
    catch e
        print e
    end try
end function
```

<details>
  <summary>View the transpiled BrightScript code</summary>

```brightscript
function getAuthToken()
    __bsc_scope = {}
    return bsc_1a2b3c4d_promises_chain(bsc_1a2b3c4d_promises_try(function(__bsc_value, __bsc_scope)
        return getUsernameAsync()
    end function, [invalid, __bsc_scope]), __bsc_scope).then(function(__bsc_value, __bsc_scope)
        __bsc_scope.username = __bsc_value
        return promptForPassword(__bsc_scope.username)
    end function).then(function(__bsc_value, __bsc_scope)
        password = __bsc_value
        return requestAuthToken(__bsc_scope.username, password)
    end function).then(function(__bsc_value, __bsc_scope)
        authToken = __bsc_value
        return authToken
    end function).catch(function(e, __bsc_scope)
        print e
    end function).toPromise()
end function
```

</details>

An async function always returns a promise, even when it never awaits anything. The value it `return`s is what the promise resolves to, and an error it throws rejects the promise. Code before the first `await` runs right away, like a regular function.

`async` works on named functions, `sub`s, class methods, and anonymous functions:

```brighterscript
class UserService
    user as dynamic

    async function load()
        m.user = await fetchUserAsync()
    end function
end class

sub main()
    onLoad = async sub()
        await loadEverythingAsync()
    end sub
end sub
```

A class constructor (`sub new()`) can't be async. An `async sub` returns a promise like any other async function. It can't `return` a value, so its promise resolves to `invalid`.

## Where you can use `await`
`await` only works inside an async function. For now it's supported in these forms:

```brighterscript
async function main()
    await doWorkAsync()                 'standalone, ignoring the value
    user = await getUserAsync()         'assigned to a variable
    m.user = await getUserAsync()       'assigned to a property
    m.users["bob"] = await getUserAsync() 'assigned to an index
    return await getUserAsync()         'returned
end function
```

Each of these has to be directly in the body of the async function, or directly in a `try` block in that body (including a `try` nested in another `try` block). Anywhere else (inside an `if`, a loop, a `catch` block, or in the middle of a larger expression like `print await getUserAsync()`) is an error for now. Support for more places is planned. Until then, assign the awaited value to a variable first:

```brighterscript
async sub main()
    user = await getUserAsync()
    if user <> invalid then
        print user.name
    end if
end sub
```

Control flow that doesn't contain an `await` (`if`, loops, `try`/`catch`, and early `return`s) works anywhere in an async function.

`async` and `await` are still allowed as variable, function, and property names everywhere else. Inside an async function, `await` followed by a value is always an `await`.

## Types
The return type you declare on an async function is the type of the value its promise resolves to. Calling the function gives you the promise (typed [`Promise`](#the-promise-type)), and `await`ing the call gives you the declared type:

```brighterscript
async function getName() as string
    return "bob"
end function

async sub main()
    promise = getName()     'Promise
    name = await getName()  'string
end sub
```

`await`ing a value that isn't a promise (like a number or a string) gives the value back unchanged.

An async function can also `return` a promise instead of a value. The function's promise then resolves to whatever that promise resolves to.

### The `Promise` type
`Promise` is a built-in type that's available in every file without an import. Use it for a parameter, variable, or return value that holds a promise:

```brighterscript
function startLoading() as Promise
    return loadUserAsync()
end function

sub watch(promise as Promise)
    print promise.promiseState
end sub
```

It describes a promise node:

```brighterscript
interface Promise extends roSGNode
    promiseState as string
    optional promiseResult as dynamic
end interface
```

`Promise` doesn't say what type the promise resolves to, so `await`ing a `Promise` gives `dynamic`.

Your project can still declare its own `Promise`. An interface, class, or enum with that name replaces the built-in type, and a function named `Promise` can exist alongside it. If yours is an interface or class, calls to async functions are typed with it.

## The promises library
The transpiled code calls the [@rokucommunity/promises](https://github.com/rokucommunity/promises) library. When any file in your project has an async function, BrighterScript adds the library to your build and, like `bslib.brs`, imports it into every component automatically. Projects without async functions don't get it:

- `source/promises.brs` (move it with the [`promisesSourceDestinationDir`](../tooling/bsconfig.md#promisessourcedestinationdir) option)
- `components/promises/Promise.xml`, the node that the library creates its promises from (move it with the [`promisesComponentDestinationDir`](../tooling/bsconfig.md#promisescomponentdestinationdir) option)

The compiler always uses its own copy of the library, and your code never calls it directly. Its functions and its `Promise` component are prefixed with `bsc_`, a short ID for your app, and `_promises` (for example `bsc_1a2b3c4d_promises_chain`). That keeps all of the compiler's runtime code under one name that's easy to spot in stack traces, and it can't collide with your own functions or with a copy of the promises library installed by [ropm](https://github.com/rokucommunity/ropm). The ID is a hash of your `manifest` file without its version numbers, so it stays the same from one build to the next.

Async functions only work on the render thread for now. In a task thread, the promises library needs a message port and an event loop that are set up by calling the library, and your code can't call the compiler's copy.

## How it works
BrightScript functions can't see the variables of the function they're created in, so each part of an async function between `await`s becomes its own callback, and they all share a `__bsc_scope` object:

- Parameters, and any variable used in more than one callback, are stored on `__bsc_scope` (variables used in only one callback stay local)
- `m` is stored on `__bsc_scope` too, because the callbacks run with the global `m` instead of your object's
- When a `return` can be followed by more callbacks, the callbacks that come after it skip their work and pass the returned value along
