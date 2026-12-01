# SceneGraph Nodes

BrighterScript knows the type of every built-in SceneGraph node and every component in your project. Each node type is named `roSGNode` followed by the component name, for example `roSGNodeContentNode`, `roSGNodeLabel`, or `roSGNodeMyWidget` for a `<component name="MyWidget">`. Plain `roSGNode` is the base `Node` type.

The compiler infers the node type from `createObject` calls, so the fields of the node are validated:

```brighterscript
sub example()
    label = createObject("roSGNode", "Label") ' label is roSGNodeLabel
    label.text = "Hello"                      ' `text` is a known string field
    label.text = 123                          ' error: integer is not compatible with string
end sub
```

You can also use node types in type annotations and typecasts:

```brighterscript
sub setTitle(content as roSGNodeContentNode, title as string)
    content.title = title
end sub
```

## Node member validation

In BrighterScript (`.bs`) files, every member of a node is validated, including on generic node types like `roSGNode` and `roSGNodeContentNode`. Reading or writing a field that the node type doesn't have is an error:

```brighterscript
sub example()
    node = createObject("roSGNode", "ContentNode")
    node.title = "Hello"         ' ok: `title` is a ContentNode field
    node.notDefinedProp = true   ' error: Cannot find name 'notDefinedProp' for type 'roSGNodeContentNode'
    print node.notDefinedProp    ' error
end sub
```

For fields that only exist at runtime, use [bracket access](#bracket-access), or describe the node with an [interface](interfaces.md) that extends the node type:

```brighterscript
interface MyContentNode extends roSGNodeContentNode
    notDefinedProp as boolean
end interface

sub example()
    node = createObject("roSGNode", "ContentNode") as MyContentNode
    node.addFields({ notDefinedProp: false })
    node.notDefinedProp = true ' ok
end sub
```

BrightScript (`.brs`) files are not affected: unknown node members there are still treated as `dynamic`.

This is controlled by the [`strictNodeMembers`](../tooling/bsconfig.md#strictnodemembers) compiler option, which defaults to `true`. That option is temporary and will be removed before the v1 release.

## Bracket access

Nodes can be read and written with a string key in square brackets. This works for fields the compiler doesn't know about, such as fields added at runtime with `addFields()` or `update(data, true)`, or a field name held in a variable.

The compiler does not look up the field for bracket access. The result is always `dynamic`, and assignments are not type checked:

```brighterscript
sub example(fieldName as string)
    node = createObject("roSGNode", "ContentNode")

    node["customField"] = true     ' allowed, even though ContentNode has no `customField`
    print node["customField"]      ' allowed, and the result is dynamic

    node[fieldName] = "some value" ' a string variable works too
    print node[fieldName]
end sub
```

The key must be a string. A key whose type is known to be something else is an error (`invalid-node-index-type`):

```brighterscript
sub example()
    node = createObject("roSGNode", "ContentNode")
    isEnabled = true

    print node[true]      ' error: Node 'roSGNodeContentNode' can only be indexed by a string key, but was indexed by 'boolean'
    node[isEnabled] = 1   ' error
    print node[1]         ' error
end sub
```

Keys typed as `dynamic` or `object`, and enum members with string values, are allowed.

When you know the field name, prefer dot access (`node.customField`). It is validated against the node's fields, and you get completions and hovers for it.
