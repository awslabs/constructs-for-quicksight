# API Reference <a name="API Reference" id="api-reference"></a>

## Constructs <a name="Constructs" id="Constructs"></a>

### QuickSightAnalysis <a name="QuickSightAnalysis" id="@cfq/cdk.QuickSightAnalysis"></a>

Emits a core `Analysis` as `AWS::QuickSight::Analysis`.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightAnalysis.Initializer"></a>

```typescript
import { QuickSightAnalysis } from '@cfq/cdk'

new QuickSightAnalysis(scope: Construct, id: string, props: QuickSightAnalysisProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightAnalysisProps">QuickSightAnalysisProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightAnalysis.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightAnalysis.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightAnalysis.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightAnalysisProps">QuickSightAnalysisProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightAnalysis.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightAnalysis.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightAnalysis.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightAnalysis.isConstruct"></a>

```typescript
import { QuickSightAnalysis } from '@cfq/cdk'

QuickSightAnalysis.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightAnalysis.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightAnalysis.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnAnalysis</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightAnalysis.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightAnalysis.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightAnalysis.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightAnalysis.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightAnalysis.property.cfn"></a>

```typescript
public readonly cfn: CfnAnalysis;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnAnalysis

---


### QuickSightDashboard <a name="QuickSightDashboard" id="@cfq/cdk.QuickSightDashboard"></a>

Emits a core `Dashboard` as `AWS::QuickSight::Dashboard`, with the static-asset, self-URL and caller placeholders substituted.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightDashboard.Initializer"></a>

```typescript
import { QuickSightDashboard } from '@cfq/cdk'

new QuickSightDashboard(scope: Construct, id: string, props: QuickSightDashboardProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDashboard.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboard.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboard.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightDashboardProps">QuickSightDashboardProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightDashboard.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightDashboard.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightDashboard.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightDashboardProps">QuickSightDashboardProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDashboard.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightDashboard.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightDashboard.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightDashboard.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightDashboard.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDashboard.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightDashboard.isConstruct"></a>

```typescript
import { QuickSightDashboard } from '@cfq/cdk'

QuickSightDashboard.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightDashboard.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDashboard.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightDashboard.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboard.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboard.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboard.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnDashboard</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboard.property.consoleUrl">consoleUrl</a></code> | <code>string</code> | The dashboard's console URL, as substituted for `${dashboard_self_url}`. |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightDashboard.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightDashboard.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightDashboard.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightDashboard.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightDashboard.property.cfn"></a>

```typescript
public readonly cfn: CfnDashboard;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnDashboard

---

##### `consoleUrl`<sup>Required</sup> <a name="consoleUrl" id="@cfq/cdk.QuickSightDashboard.property.consoleUrl"></a>

```typescript
public readonly consoleUrl: string;
```

- *Type:* string

The dashboard's console URL, as substituted for `${dashboard_self_url}`.

---


### QuickSightDataSet <a name="QuickSightDataSet" id="@cfq/cdk.QuickSightDataSet"></a>

Emits a core `DataSet` as `AWS::QuickSight::DataSet`;

DataPrep and legacy shapes are the core's choice.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightDataSet.Initializer"></a>

```typescript
import { QuickSightDataSet } from '@cfq/cdk'

new QuickSightDataSet(scope: Construct, id: string, props: QuickSightDataSetProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSet.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSet.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSet.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightDataSetProps">QuickSightDataSetProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightDataSet.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightDataSet.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightDataSet.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightDataSetProps">QuickSightDataSetProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSet.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightDataSet.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightDataSet.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightDataSet.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightDataSet.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSet.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightDataSet.isConstruct"></a>

```typescript
import { QuickSightDataSet } from '@cfq/cdk'

QuickSightDataSet.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightDataSet.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSet.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightDataSet.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSet.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSet.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSet.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnDataSet</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightDataSet.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightDataSet.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightDataSet.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightDataSet.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightDataSet.property.cfn"></a>

```typescript
public readonly cfn: CfnDataSet;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnDataSet

---


### QuickSightDataSource <a name="QuickSightDataSource" id="@cfq/cdk.QuickSightDataSource"></a>

Emits a core `DataSource` as `AWS::QuickSight::DataSource`.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightDataSource.Initializer"></a>

```typescript
import { QuickSightDataSource } from '@cfq/cdk'

new QuickSightDataSource(scope: Construct, id: string, props: QuickSightDataSourceProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSource.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSource.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSource.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightDataSourceProps">QuickSightDataSourceProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightDataSource.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightDataSource.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightDataSource.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightDataSourceProps">QuickSightDataSourceProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSource.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightDataSource.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightDataSource.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightDataSource.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightDataSource.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSource.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightDataSource.isConstruct"></a>

```typescript
import { QuickSightDataSource } from '@cfq/cdk'

QuickSightDataSource.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightDataSource.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSource.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightDataSource.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSource.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSource.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDataSource.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnDataSource</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightDataSource.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightDataSource.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightDataSource.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightDataSource.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightDataSource.property.cfn"></a>

```typescript
public readonly cfn: CfnDataSource;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnDataSource

---


### QuickSightFlow <a name="QuickSightFlow" id="@cfq/cdk.QuickSightFlow"></a>

Emits a core `Flow` as `AWS::QuickSight::Flow`.

`cfn` is a generic `CfnResource` of type `AWS::QuickSight::Flow`, not the typed `CfnFlow` that `aws-cdk-lib` 2.278.0 ships: the
constructor of `CfnFlow` throws on a `flowDefinition` that is `null` (`requireProperty` reads `null` as missing), which would
turn a flow whose document is `null` into an error with no path when the adapter is built, where the rule below refuses it at
synth, at the path of the `null`. The base renders core's JSON through it, so `FlowDefinition` reaches the template as the document
was given to the core resource, except where aws-cdk-lib's token resolver changes it (docs/limitations.md lists how): the
resolver builds each object it walks by assigning its keys to `{}`, so a `__proto__` key sets the prototype of the result and
is left out of the template, and text shaped like a CDK token (`${Token[...]}`) in a key or a string is read as a token.

The adapter copies core's properties and runs none of the generated validators, so this class runs the schema rule over the
core resource when the CDK app synthesizes: a `null` anywhere in the document, or the document being `null`, fails the synth
with the path of the `null`, as `QuickSightApp.synth()` refuses it, where CloudFormation would refuse it at deploy. The rule
is read through the app's rule set, as `synth()` reads it, so an app whose rule set leaves it out is checked by neither.
Nothing else in the document is validated.

The resource has no id property: the service assigns the `FlowId` and the arn (`Arn` is the primary identifier, and
`FlowId` is read-only in the registry schema), so the core resource writes none and nothing is checked or removed here.
The core resource's `resourceId` is never a property. The logical id of the CloudFormation resource comes from the path of
this construct, as for every CDK resource: the id given to `QuickSightFlow`, or the core construct's path under
`QuickSightStack`.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightFlow.Initializer"></a>

```typescript
import { QuickSightFlow } from '@cfq/cdk'

new QuickSightFlow(scope: Construct, id: string, props: QuickSightFlowProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFlow.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFlow.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFlow.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightFlowProps">QuickSightFlowProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightFlow.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightFlow.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightFlow.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightFlowProps">QuickSightFlowProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFlow.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightFlow.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightFlow.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightFlow.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightFlow.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFlow.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightFlow.isConstruct"></a>

```typescript
import { QuickSightFlow } from '@cfq/cdk'

QuickSightFlow.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightFlow.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFlow.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightFlow.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFlow.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFlow.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFlow.property.cfn">cfn</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightFlow.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightFlow.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightFlow.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightFlow.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightFlow.property.cfn"></a>

```typescript
public readonly cfn: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---


### QuickSightFolder <a name="QuickSightFolder" id="@cfq/cdk.QuickSightFolder"></a>

Emits a core `Folder` as `AWS::QuickSight::Folder`; a parent folder is a dependency and its ARN is rewritten.

The previous minimum supported `aws-cdk-lib` (2.156.0) shipped no `CfnFolder`, so `cfn` is a generic
`CfnResource` of type `AWS::QuickSight::Folder`. The base renders core's JSON through it, as for every
typed L1.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightFolder.Initializer"></a>

```typescript
import { QuickSightFolder } from '@cfq/cdk'

new QuickSightFolder(scope: Construct, id: string, props: QuickSightFolderProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFolder.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFolder.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFolder.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightFolderProps">QuickSightFolderProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightFolder.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightFolder.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightFolder.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightFolderProps">QuickSightFolderProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFolder.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightFolder.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightFolder.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightFolder.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightFolder.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFolder.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightFolder.isConstruct"></a>

```typescript
import { QuickSightFolder } from '@cfq/cdk'

QuickSightFolder.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightFolder.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFolder.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightFolder.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFolder.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFolder.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightFolder.property.cfn">cfn</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightFolder.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightFolder.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightFolder.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightFolder.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightFolder.property.cfn"></a>

```typescript
public readonly cfn: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---


### QuickSightRefreshSchedule <a name="QuickSightRefreshSchedule" id="@cfq/cdk.QuickSightRefreshSchedule"></a>

Emits a core `RefreshSchedule` as `AWS::QuickSight::RefreshSchedule`.

The resource has no top-level
id property: its identity is `DataSetId` plus `Schedule.ScheduleId`, so the id check reads the nested one.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightRefreshSchedule.Initializer"></a>

```typescript
import { QuickSightRefreshSchedule } from '@cfq/cdk'

new QuickSightRefreshSchedule(scope: Construct, id: string, props: QuickSightRefreshScheduleProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightRefreshScheduleProps">QuickSightRefreshScheduleProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightRefreshSchedule.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightRefreshSchedule.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightRefreshSchedule.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightRefreshScheduleProps">QuickSightRefreshScheduleProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightRefreshSchedule.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightRefreshSchedule.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightRefreshSchedule.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightRefreshSchedule.isConstruct"></a>

```typescript
import { QuickSightRefreshSchedule } from '@cfq/cdk'

QuickSightRefreshSchedule.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightRefreshSchedule.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightRefreshSchedule.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnRefreshSchedule</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightRefreshSchedule.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightRefreshSchedule.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightRefreshSchedule.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightRefreshSchedule.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightRefreshSchedule.property.cfn"></a>

```typescript
public readonly cfn: CfnRefreshSchedule;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnRefreshSchedule

---


### QuickSightResourceAdapter <a name="QuickSightResourceAdapter" id="@cfq/cdk.QuickSightResourceAdapter"></a>

Shared behavior of every QuickSight* adapter construct.

The core resource's `toCloudFormation().properties` is the exact CloudFormation JSON. The subclass creates a typed
L1 from `rawPropertiesClass`, handing it the camelCase constructor properties (so its required members and typed
fields are filled), and the base then gives the L1 the JSON itself to render: `AwsAccountId` is the stack's account,
never the core app's, and every other value is a `Lazy` so that, at synth, every string equal to a dependency's core
ARN is rewritten to that dependency's `Fn::GetAtt Arn` and every `${cfq:dataset:<identifier>}` placeholder, through
the source's declaration map, to the `Fn::GetAtt Arn` of the DataSet adapter bound there; an adapter created before
its dependency's adapter still gets the right ARN. Empty maps, members the installed aws-cdk-lib does not model and
PascalCase bodies reach the template as core wrote them.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightResourceAdapter.Initializer"></a>

```typescript
import { QuickSightResourceAdapter } from '@cfq/cdk'

new QuickSightResourceAdapter(scope: Construct, id: string, source: QuickSightResource, idPropertyName: string)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.idPropertyName">idPropertyName</a></code> | <code>string</code> | the top-level id property of the core resource; |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.id"></a>

- *Type:* string

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.source"></a>

- *Type:* @cfq/core.QuickSightResource

---

##### `idPropertyName`<sup>Required</sup> <a name="idPropertyName" id="@cfq/cdk.QuickSightResourceAdapter.Initializer.parameter.idPropertyName"></a>

- *Type:* string

the top-level id property of the core resource;

an empty string means the resource
has none, and nothing is checked or removed.

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightResourceAdapter.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightResourceAdapter.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightResourceAdapter.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightResourceAdapter.isConstruct"></a>

```typescript
import { QuickSightResourceAdapter } from '@cfq/cdk'

QuickSightResourceAdapter.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightResourceAdapter.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightResourceAdapter.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightResourceAdapter.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightResourceAdapter.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightResourceAdapter.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightResourceAdapter.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---


### QuickSightSpace <a name="QuickSightSpace" id="@cfq/cdk.QuickSightSpace"></a>

Emits a core `Space` as `AWS::QuickSight::Space`; every resource it binds is a dependency and its ARN is rewritten.

`cfn` is the typed `CfnSpace`, built from core's top-level properties; the base renders core's JSON through it, as for every
typed L1, so `Resources` reaches the template. A `Resources` arn written by hand that names a DataSet, a Dashboard, a Topic or
a TopicV2 of the same app is refused, because it would add no `DependsOn`: when the adapter is built, and again as a validation
when the CDK app synthesizes, so a resource built after the adapter is caught.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightSpace.Initializer"></a>

```typescript
import { QuickSightSpace } from '@cfq/cdk'

new QuickSightSpace(scope: Construct, id: string, props: QuickSightSpaceProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightSpace.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightSpace.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightSpace.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightSpaceProps">QuickSightSpaceProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightSpace.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightSpace.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightSpace.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightSpaceProps">QuickSightSpaceProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightSpace.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightSpace.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightSpace.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightSpace.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightSpace.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightSpace.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightSpace.isConstruct"></a>

```typescript
import { QuickSightSpace } from '@cfq/cdk'

QuickSightSpace.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightSpace.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightSpace.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightSpace.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightSpace.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightSpace.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightSpace.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnSpace</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightSpace.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightSpace.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightSpace.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightSpace.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightSpace.property.cfn"></a>

```typescript
public readonly cfn: CfnSpace;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnSpace

---


### QuickSightStack <a name="QuickSightStack" id="@cfq/cdk.QuickSightStack"></a>

One `Cfn*` per core resource, created in dependency order so `DependsOn` and ARN references resolve.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightStack.Initializer"></a>

```typescript
import { QuickSightStack } from '@cfq/cdk'

new QuickSightStack(scope: Construct, id: string, props: QuickSightStackProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightStack.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightStack.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightStack.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightStackProps">QuickSightStackProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightStack.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightStack.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightStack.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightStackProps">QuickSightStackProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightStack.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightStack.with">with</a></code> | Applies one or more mixins to this construct. |
| <code><a href="#@cfq/cdk.QuickSightStack.addDependency">addDependency</a></code> | Add a dependency between this stack and another stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.addMetadata">addMetadata</a></code> | Adds an arbitrary key-value pair, with information you want to record about the stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.addStackDependency">addStackDependency</a></code> | Add a dependency between this stack and another stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.addStackTag">addStackTag</a></code> | Configure a stack tag. |
| <code><a href="#@cfq/cdk.QuickSightStack.addTransform">addTransform</a></code> | Add a Transform to this stack. A Transform is a macro that AWS CloudFormation uses to process your template. |
| <code><a href="#@cfq/cdk.QuickSightStack.exportStringListValue">exportStringListValue</a></code> | Create a CloudFormation Export for a string list value. |
| <code><a href="#@cfq/cdk.QuickSightStack.exportValue">exportValue</a></code> | Create a CloudFormation Export for a string value. |
| <code><a href="#@cfq/cdk.QuickSightStack.formatArn">formatArn</a></code> | Creates an ARN from components. |
| <code><a href="#@cfq/cdk.QuickSightStack.getLogicalId">getLogicalId</a></code> | Allocates a stack-unique CloudFormation-compatible logical identity for a specific resource. |
| <code><a href="#@cfq/cdk.QuickSightStack.regionalFact">regionalFact</a></code> | Look up a fact value for the given fact for the region of this stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.removeStackTag">removeStackTag</a></code> | Remove a stack tag. |
| <code><a href="#@cfq/cdk.QuickSightStack.renameLogicalId">renameLogicalId</a></code> | Rename a generated logical identities. |
| <code><a href="#@cfq/cdk.QuickSightStack.reportMissingContextKey">reportMissingContextKey</a></code> | Indicate that a context key was expected. |
| <code><a href="#@cfq/cdk.QuickSightStack.resolve">resolve</a></code> | Resolve a tokenized value in the context of the current stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.splitArn">splitArn</a></code> | Splits the provided ARN into its components. |
| <code><a href="#@cfq/cdk.QuickSightStack.toJsonString">toJsonString</a></code> | Convert an object, potentially containing tokens, to a JSON string. |
| <code><a href="#@cfq/cdk.QuickSightStack.toYamlString">toYamlString</a></code> | Convert an object, potentially containing tokens, to a YAML string. |
| <code><a href="#@cfq/cdk.QuickSightStack.adapterFor">adapterFor</a></code> | The adapter created for `resource`; |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightStack.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightStack.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightStack.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

---

##### ~~`addDependency`~~ <a name="addDependency" id="@cfq/cdk.QuickSightStack.addDependency"></a>

```typescript
public addDependency(target: Stack, reason?: string): void
```

Add a dependency between this stack and another stack.

This can be used to define dependencies between any two stacks within an
app, and also supports nested stacks.

Stack dependencies may not cross Stage boundaries.

This method has been renamed to `addStackDependency` to more clearly
set it apart from `construct.node.addDependency`. See the documentation
of that function for more details.

###### `target`<sup>Required</sup> <a name="target" id="@cfq/cdk.QuickSightStack.addDependency.parameter.target"></a>

- *Type:* aws-cdk-lib.Stack

---

###### `reason`<sup>Optional</sup> <a name="reason" id="@cfq/cdk.QuickSightStack.addDependency.parameter.reason"></a>

- *Type:* string

---

##### `addMetadata` <a name="addMetadata" id="@cfq/cdk.QuickSightStack.addMetadata"></a>

```typescript
public addMetadata(key: string, value: any): void
```

Adds an arbitrary key-value pair, with information you want to record about the stack.

These get translated to the Metadata section of the generated template.

> [https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/metadata-section-structure.html](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/metadata-section-structure.html)

###### `key`<sup>Required</sup> <a name="key" id="@cfq/cdk.QuickSightStack.addMetadata.parameter.key"></a>

- *Type:* string

---

###### `value`<sup>Required</sup> <a name="value" id="@cfq/cdk.QuickSightStack.addMetadata.parameter.value"></a>

- *Type:* any

---

##### `addStackDependency` <a name="addStackDependency" id="@cfq/cdk.QuickSightStack.addStackDependency"></a>

```typescript
public addStackDependency(target: Stack, reason?: string): void
```

Add a dependency between this stack and another stack.

This can be used to define dependencies between any two stacks within an
app, and also supports nested stacks.

Stack dependencies may not cross Stage boundaries.

This method only adds dependencies between stacks. If you are looking
for a generic construct-to-construct dependency mechanism, use
`construct.node.addDependency` instead.

###### `target`<sup>Required</sup> <a name="target" id="@cfq/cdk.QuickSightStack.addStackDependency.parameter.target"></a>

- *Type:* aws-cdk-lib.Stack

---

###### `reason`<sup>Optional</sup> <a name="reason" id="@cfq/cdk.QuickSightStack.addStackDependency.parameter.reason"></a>

- *Type:* string

---

##### `addStackTag` <a name="addStackTag" id="@cfq/cdk.QuickSightStack.addStackTag"></a>

```typescript
public addStackTag(tagName: string, tagValue: string): void
```

Configure a stack tag.

At deploy time, CloudFormation will automatically apply all stack tags to all resources in the stack.

###### `tagName`<sup>Required</sup> <a name="tagName" id="@cfq/cdk.QuickSightStack.addStackTag.parameter.tagName"></a>

- *Type:* string

---

###### `tagValue`<sup>Required</sup> <a name="tagValue" id="@cfq/cdk.QuickSightStack.addStackTag.parameter.tagValue"></a>

- *Type:* string

---

##### `addTransform` <a name="addTransform" id="@cfq/cdk.QuickSightStack.addTransform"></a>

```typescript
public addTransform(transform: string): void
```

Add a Transform to this stack. A Transform is a macro that AWS CloudFormation uses to process your template.

Duplicate values are removed when stack is synthesized.

> [https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/transform-section-structure.html](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/transform-section-structure.html)

*Example*

```typescript
declare const stack: Stack;

stack.addTransform('AWS::Serverless-2016-10-31')
```


###### `transform`<sup>Required</sup> <a name="transform" id="@cfq/cdk.QuickSightStack.addTransform.parameter.transform"></a>

- *Type:* string

The transform to add.

---

##### `exportStringListValue` <a name="exportStringListValue" id="@cfq/cdk.QuickSightStack.exportStringListValue"></a>

```typescript
public exportStringListValue(exportedValue: any, options?: ExportValueOptions): string[]
```

Create a CloudFormation Export for a string list value.

Returns a string list representing the corresponding `Fn.importValue()`
expression for this Export. The export expression is automatically wrapped with an
`Fn::Join` and the import value with an `Fn::Split`, since CloudFormation can only
export strings. You can control the name for the export by passing the `name` option.

If you don't supply a value for `name`, the value you're exporting must be
a Resource attribute (for example: `bucket.bucketName`) and it will be
given the same name as the automatic cross-stack reference that would be created
if you used the attribute in another Stack.

One of the uses for this method is to *remove* the relationship between
two Stacks established by automatic cross-stack references. It will
temporarily ensure that the CloudFormation Export still exists while you
remove the reference from the consuming stack. After that, you can remove
the resource and the manual export.

See `exportValue` for an example of this process.

###### `exportedValue`<sup>Required</sup> <a name="exportedValue" id="@cfq/cdk.QuickSightStack.exportStringListValue.parameter.exportedValue"></a>

- *Type:* any

---

###### `options`<sup>Optional</sup> <a name="options" id="@cfq/cdk.QuickSightStack.exportStringListValue.parameter.options"></a>

- *Type:* aws-cdk-lib.ExportValueOptions

---

##### `exportValue` <a name="exportValue" id="@cfq/cdk.QuickSightStack.exportValue"></a>

```typescript
public exportValue(exportedValue: any, options?: ExportValueOptions): string
```

Create a CloudFormation Export for a string value.

Returns a string representing the corresponding `Fn.importValue()`
expression for this Export. You can control the name for the export by
passing the `name` option.

If you don't supply a value for `name`, the value you're exporting must be
a Resource attribute (for example: `bucket.bucketName`) and it will be
given the same name as the automatic cross-stack reference that would be created
if you used the attribute in another Stack.

One of the uses for this method is to *remove* the relationship between
two Stacks established by automatic cross-stack references. It will
temporarily ensure that the CloudFormation Export still exists while you
remove the reference from the consuming stack. After that, you can remove
the resource and the manual export.

Here is how the process works. Let's say there are two stacks,
`producerStack` and `consumerStack`, and `producerStack` has a bucket
called `bucket`, which is referenced by `consumerStack` (perhaps because
an AWS Lambda Function writes into it, or something like that).

It is not safe to remove `producerStack.bucket` because as the bucket is being
deleted, `consumerStack` might still be using it.

Instead, the process takes two deployments:

**Deployment 1: break the relationship**:

- Make sure `consumerStack` no longer references `bucket.bucketName` (maybe the consumer
  stack now uses its own bucket, or it writes to an AWS DynamoDB table, or maybe you just
  remove the Lambda Function altogether).
- In the `ProducerStack` class, call `this.exportValue(this.bucket.bucketName)`. This
  will make sure the CloudFormation Export continues to exist while the relationship
  between the two stacks is being broken.
- Deploy (this will effectively only change the `consumerStack`, but it's safe to deploy both).

**Deployment 2: remove the bucket resource**:

- You are now free to remove the `bucket` resource from `producerStack`.
- Don't forget to remove the `exportValue()` call as well.
- Deploy again (this time only the `producerStack` will be changed -- the bucket will be deleted).

###### `exportedValue`<sup>Required</sup> <a name="exportedValue" id="@cfq/cdk.QuickSightStack.exportValue.parameter.exportedValue"></a>

- *Type:* any

---

###### `options`<sup>Optional</sup> <a name="options" id="@cfq/cdk.QuickSightStack.exportValue.parameter.options"></a>

- *Type:* aws-cdk-lib.ExportValueOptions

---

##### `formatArn` <a name="formatArn" id="@cfq/cdk.QuickSightStack.formatArn"></a>

```typescript
public formatArn(components: ArnComponents): string
```

Creates an ARN from components.

If `partition`, `region` or `account` are not specified, the stack's
partition, region and account will be used.

If any component is the empty string, an empty string will be inserted
into the generated ARN at the location that component corresponds to.

The ARN will be formatted as follows:

  arn:{partition}:{service}:{region}:{account}:{resource}{sep}{resource-name}

The required ARN pieces that are omitted will be taken from the stack that
the 'scope' is attached to. If all ARN pieces are supplied, the supplied scope
can be 'undefined'.

###### `components`<sup>Required</sup> <a name="components" id="@cfq/cdk.QuickSightStack.formatArn.parameter.components"></a>

- *Type:* aws-cdk-lib.ArnComponents

---

##### `getLogicalId` <a name="getLogicalId" id="@cfq/cdk.QuickSightStack.getLogicalId"></a>

```typescript
public getLogicalId(element: CfnElement): string
```

Allocates a stack-unique CloudFormation-compatible logical identity for a specific resource.

This method is called when a `CfnElement` is created and used to render the
initial logical identity of resources. Logical ID renames are applied at
this stage.

This method uses the protected method `allocateLogicalId` to render the
logical ID for an element. To modify the naming scheme, extend the `Stack`
class and override this method.

###### `element`<sup>Required</sup> <a name="element" id="@cfq/cdk.QuickSightStack.getLogicalId.parameter.element"></a>

- *Type:* aws-cdk-lib.CfnElement

The CloudFormation element for which a logical identity is needed.

---

##### `regionalFact` <a name="regionalFact" id="@cfq/cdk.QuickSightStack.regionalFact"></a>

```typescript
public regionalFact(factName: string, defaultValue?: string): string
```

Look up a fact value for the given fact for the region of this stack.

Will return a definite value only if the region of the current stack is resolved.
If not, a lookup map will be added to the stack and the lookup will be done at
CDK deployment time.

What regions will be included in the lookup map is controlled by the
`@aws-cdk/core:target-partitions` context value: it must be set to a list
of partitions, and only regions from the given partitions will be included.
If no such context key is set, all regions will be included.

This function is intended to be used by construct library authors. Application
builders can rely on the abstractions offered by construct libraries and do
not have to worry about regional facts.

If `defaultValue` is not given, it is an error if the fact is unknown for
the given region.

###### `factName`<sup>Required</sup> <a name="factName" id="@cfq/cdk.QuickSightStack.regionalFact.parameter.factName"></a>

- *Type:* string

---

###### `defaultValue`<sup>Optional</sup> <a name="defaultValue" id="@cfq/cdk.QuickSightStack.regionalFact.parameter.defaultValue"></a>

- *Type:* string

---

##### `removeStackTag` <a name="removeStackTag" id="@cfq/cdk.QuickSightStack.removeStackTag"></a>

```typescript
public removeStackTag(tagName: string): void
```

Remove a stack tag.

At deploy time, CloudFormation will automatically apply all stack tags to all resources in the stack.

###### `tagName`<sup>Required</sup> <a name="tagName" id="@cfq/cdk.QuickSightStack.removeStackTag.parameter.tagName"></a>

- *Type:* string

---

##### `renameLogicalId` <a name="renameLogicalId" id="@cfq/cdk.QuickSightStack.renameLogicalId"></a>

```typescript
public renameLogicalId(oldId: string, newId: string): void
```

Rename a generated logical identities.

To modify the naming scheme strategy, extend the `Stack` class and
override the `allocateLogicalId` method.

###### `oldId`<sup>Required</sup> <a name="oldId" id="@cfq/cdk.QuickSightStack.renameLogicalId.parameter.oldId"></a>

- *Type:* string

---

###### `newId`<sup>Required</sup> <a name="newId" id="@cfq/cdk.QuickSightStack.renameLogicalId.parameter.newId"></a>

- *Type:* string

---

##### `reportMissingContextKey` <a name="reportMissingContextKey" id="@cfq/cdk.QuickSightStack.reportMissingContextKey"></a>

```typescript
public reportMissingContextKey(report: MissingContext): void
```

Indicate that a context key was expected.

Contains instructions which will be emitted into the cloud assembly on how
the key should be supplied.

###### `report`<sup>Required</sup> <a name="report" id="@cfq/cdk.QuickSightStack.reportMissingContextKey.parameter.report"></a>

- *Type:* aws-cdk-lib.cloud_assembly_schema.MissingContext

The set of parameters needed to obtain the context.

---

##### `resolve` <a name="resolve" id="@cfq/cdk.QuickSightStack.resolve"></a>

```typescript
public resolve(obj: any): any
```

Resolve a tokenized value in the context of the current stack.

###### `obj`<sup>Required</sup> <a name="obj" id="@cfq/cdk.QuickSightStack.resolve.parameter.obj"></a>

- *Type:* any

---

##### `splitArn` <a name="splitArn" id="@cfq/cdk.QuickSightStack.splitArn"></a>

```typescript
public splitArn(arn: string, arnFormat: ArnFormat): ArnComponents
```

Splits the provided ARN into its components.

Works both if 'arn' is a string like 'arn:aws:s3:::bucket',
and a Token representing a dynamic CloudFormation expression
(in which case the returned components will also be dynamic CloudFormation expressions,
encoded as Tokens).

###### `arn`<sup>Required</sup> <a name="arn" id="@cfq/cdk.QuickSightStack.splitArn.parameter.arn"></a>

- *Type:* string

the ARN to split into its components.

---

###### `arnFormat`<sup>Required</sup> <a name="arnFormat" id="@cfq/cdk.QuickSightStack.splitArn.parameter.arnFormat"></a>

- *Type:* aws-cdk-lib.ArnFormat

the expected format of 'arn' - depends on what format the service 'arn' represents uses.

---

##### `toJsonString` <a name="toJsonString" id="@cfq/cdk.QuickSightStack.toJsonString"></a>

```typescript
public toJsonString(obj: any, space?: number): string
```

Convert an object, potentially containing tokens, to a JSON string.

###### `obj`<sup>Required</sup> <a name="obj" id="@cfq/cdk.QuickSightStack.toJsonString.parameter.obj"></a>

- *Type:* any

---

###### `space`<sup>Optional</sup> <a name="space" id="@cfq/cdk.QuickSightStack.toJsonString.parameter.space"></a>

- *Type:* number

---

##### `toYamlString` <a name="toYamlString" id="@cfq/cdk.QuickSightStack.toYamlString"></a>

```typescript
public toYamlString(obj: any): string
```

Convert an object, potentially containing tokens, to a YAML string.

###### `obj`<sup>Required</sup> <a name="obj" id="@cfq/cdk.QuickSightStack.toYamlString.parameter.obj"></a>

- *Type:* any

---

##### `adapterFor` <a name="adapterFor" id="@cfq/cdk.QuickSightStack.adapterFor"></a>

```typescript
public adapterFor(resource: QuickSightResource): QuickSightResourceAdapter
```

The adapter created for `resource`;

refuses a resource that is not in this stack's app.

###### `resource`<sup>Required</sup> <a name="resource" id="@cfq/cdk.QuickSightStack.adapterFor.parameter.resource"></a>

- *Type:* @cfq/core.QuickSightResource

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightStack.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |
| <code><a href="#@cfq/cdk.QuickSightStack.consumeListReference">consumeListReference</a></code> | Override the reference strength for a specific cross-stack string list reference. |
| <code><a href="#@cfq/cdk.QuickSightStack.consumeReference">consumeReference</a></code> | Override the reference strength for a specific cross-stack reference value. |
| <code><a href="#@cfq/cdk.QuickSightStack.isStack">isStack</a></code> | Return whether the given object is a Stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.of">of</a></code> | Looks up the first stack scope in which `construct` is defined. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightStack.isConstruct"></a>

```typescript
import { QuickSightStack } from '@cfq/cdk'

QuickSightStack.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightStack.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

##### `consumeListReference` <a name="consumeListReference" id="@cfq/cdk.QuickSightStack.consumeListReference"></a>

```typescript
import { QuickSightStack } from '@cfq/cdk'

QuickSightStack.consumeListReference(value: string[], strength?: ReferenceStrength)
```

Override the reference strength for a specific cross-stack string list reference.

This is the string list equivalent of `consumeReference`.

###### `value`<sup>Required</sup> <a name="value" id="@cfq/cdk.QuickSightStack.consumeListReference.parameter.value"></a>

- *Type:* string[]

A tokenized string list reference.

---

###### `strength`<sup>Optional</sup> <a name="strength" id="@cfq/cdk.QuickSightStack.consumeListReference.parameter.strength"></a>

- *Type:* aws-cdk-lib.ReferenceStrength

The reference strength to use.

Defaults to `BOTH`.

---

##### `consumeReference` <a name="consumeReference" id="@cfq/cdk.QuickSightStack.consumeReference"></a>

```typescript
import { QuickSightStack } from '@cfq/cdk'

QuickSightStack.consumeReference(value: string, strength?: ReferenceStrength)
```

Override the reference strength for a specific cross-stack reference value.

Use this to weaken (or strengthen) an individual reference without
affecting other references to the same resource. For example:

```ts
// producerStack defines an SNS topic
declare const topic: sns.Topic;

// consumerStack subscribes to it with a weak reference,
// so the producer can be torn down without blocking on this consumer
const consumerStack = new Stack(app, 'Consumer', {
  env: { account: '123456789012', region: 'us-east-1' },
});
new sns.Subscription(consumerStack, 'Subscription', {
  topic: sns.Topic.fromTopicArn(consumerStack, 'Topic', Stack.consumeReference(topic.topicArn)),
  endpoint: 'https://example.com/webhook',
  protocol: sns.SubscriptionProtocol.HTTPS,
});
```

###### `value`<sup>Required</sup> <a name="value" id="@cfq/cdk.QuickSightStack.consumeReference.parameter.value"></a>

- *Type:* string

A tokenized string reference (e.g. `bucket.bucketArn`).

---

###### `strength`<sup>Optional</sup> <a name="strength" id="@cfq/cdk.QuickSightStack.consumeReference.parameter.strength"></a>

- *Type:* aws-cdk-lib.ReferenceStrength

The reference strength to use.

Defaults to `BOTH`.

---

##### `isStack` <a name="isStack" id="@cfq/cdk.QuickSightStack.isStack"></a>

```typescript
import { QuickSightStack } from '@cfq/cdk'

QuickSightStack.isStack(x: any)
```

Return whether the given object is a Stack.

We do attribute detection since we can't reliably use 'instanceof'.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightStack.isStack.parameter.x"></a>

- *Type:* any

---

##### `of` <a name="of" id="@cfq/cdk.QuickSightStack.of"></a>

```typescript
import { QuickSightStack } from '@cfq/cdk'

QuickSightStack.of(construct: IConstruct)
```

Looks up the first stack scope in which `construct` is defined.

Fails if there is no stack up the tree.

Will return the closest containing `Stack` or `NestedStack`.

###### `construct`<sup>Required</sup> <a name="construct" id="@cfq/cdk.QuickSightStack.of.parameter.construct"></a>

- *Type:* constructs.IConstruct

The construct to start the search from.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightStack.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.account">account</a></code> | <code>string</code> | The AWS account into which this stack will be deployed. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.artifactId">artifactId</a></code> | <code>string</code> | The ID of the cloud assembly artifact for this stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.availabilityZones">availabilityZones</a></code> | <code>string[]</code> | Returns the list of AZs that are available in the AWS environment (account/region) associated with this stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.bundlingRequired">bundlingRequired</a></code> | <code>boolean</code> | Indicates whether the stack requires bundling or not. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.dependencies">dependencies</a></code> | <code>aws-cdk-lib.Stack[]</code> | Return the stacks this stack depends on. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.env">env</a></code> | <code>aws-cdk-lib.interfaces.ResourceEnvironment</code> | The environment this Stack deploys to. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.environment">environment</a></code> | <code>string</code> | The environment coordinates in which this stack is deployed. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.nested">nested</a></code> | <code>boolean</code> | Indicates if this is a nested stack, in which case `parentStack` will include a reference to its parent. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.notificationArns">notificationArns</a></code> | <code>string[]</code> | The `AWS::NotificationARNs` pseudo parameter for this stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.partition">partition</a></code> | <code>string</code> | The partition in which this stack is defined. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.region">region</a></code> | <code>string</code> | The AWS region into which this stack will be deployed (e.g. `us-west-2`). |
| <code><a href="#@cfq/cdk.QuickSightStack.property.stackId">stackId</a></code> | <code>string</code> | The ID of the stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.stackName">stackName</a></code> | <code>string</code> | The concrete CloudFormation physical stack name. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.synthesizer">synthesizer</a></code> | <code>aws-cdk-lib.IStackSynthesizer</code> | Synthesis method for this stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.tags">tags</a></code> | <code>aws-cdk-lib.TagManager</code> | Tags to be applied to the stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.templateFile">templateFile</a></code> | <code>string</code> | The name of the CloudFormation template file emitted to the output directory during synthesis. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.templateOptions">templateOptions</a></code> | <code>aws-cdk-lib.ITemplateOptions</code> | Options for CloudFormation template (like version, transform, description). |
| <code><a href="#@cfq/cdk.QuickSightStack.property.urlSuffix">urlSuffix</a></code> | <code>string</code> | The Amazon domain suffix for the region in which this stack is defined. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.nestedStackParent">nestedStackParent</a></code> | <code>aws-cdk-lib.Stack</code> | If this is a nested stack, returns its parent stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.nestedStackResource">nestedStackResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | If this is a nested stack, this represents its `AWS::CloudFormation::Stack` resource. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.terminationProtection">terminationProtection</a></code> | <code>boolean</code> | Whether termination protection is enabled for this stack. |
| <code><a href="#@cfq/cdk.QuickSightStack.property.adapters">adapters</a></code> | <code><a href="#@cfq/cdk.QuickSightResourceAdapter">QuickSightResourceAdapter</a>[]</code> | The adapters, in the order they were created. |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightStack.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `account`<sup>Required</sup> <a name="account" id="@cfq/cdk.QuickSightStack.property.account"></a>

```typescript
public readonly account: string;
```

- *Type:* string

The AWS account into which this stack will be deployed.

This value is resolved according to the following rules:

1. The value provided to `env.account` when the stack is defined. This can
   either be a concrete account (e.g. `585695031111`) or the
   `Aws.ACCOUNT_ID` token.
3. `Aws.ACCOUNT_ID`, which represents the CloudFormation intrinsic reference
   `{ "Ref": "AWS::AccountId" }` encoded as a string token.

Preferably, you should use the return value as an opaque string and not
attempt to parse it to implement your logic. If you do, you must first
check that it is a concrete value an not an unresolved token. If this
value is an unresolved token (`Token.isUnresolved(stack.account)` returns
`true`), this implies that the user wishes that this stack will synthesize
into an **account-agnostic template**. In this case, your code should either
fail (throw an error, emit a synth error using `Annotations.of(construct).addError()`) or
implement some other account-agnostic behavior.

---

##### `artifactId`<sup>Required</sup> <a name="artifactId" id="@cfq/cdk.QuickSightStack.property.artifactId"></a>

```typescript
public readonly artifactId: string;
```

- *Type:* string

The ID of the cloud assembly artifact for this stack.

---

##### `availabilityZones`<sup>Required</sup> <a name="availabilityZones" id="@cfq/cdk.QuickSightStack.property.availabilityZones"></a>

```typescript
public readonly availabilityZones: string[];
```

- *Type:* string[]

Returns the list of AZs that are available in the AWS environment (account/region) associated with this stack.

If the stack is environment-agnostic (either account and/or region are
tokens), this property will return an array with 2 tokens that will resolve
at deploy-time to the first two availability zones returned from CloudFormation's
`Fn::GetAZs` intrinsic function.

If they are not available in the context, returns a set of dummy values and
reports them as missing, and let the CLI resolve them by calling EC2
`DescribeAvailabilityZones` on the target environment.

To specify a different strategy for selecting availability zones override this method.

---

##### `bundlingRequired`<sup>Required</sup> <a name="bundlingRequired" id="@cfq/cdk.QuickSightStack.property.bundlingRequired"></a>

```typescript
public readonly bundlingRequired: boolean;
```

- *Type:* boolean

Indicates whether the stack requires bundling or not.

---

##### `dependencies`<sup>Required</sup> <a name="dependencies" id="@cfq/cdk.QuickSightStack.property.dependencies"></a>

```typescript
public readonly dependencies: Stack[];
```

- *Type:* aws-cdk-lib.Stack[]

Return the stacks this stack depends on.

---

##### `env`<sup>Required</sup> <a name="env" id="@cfq/cdk.QuickSightStack.property.env"></a>

```typescript
public readonly env: ResourceEnvironment;
```

- *Type:* aws-cdk-lib.interfaces.ResourceEnvironment

The environment this Stack deploys to.

---

##### `environment`<sup>Required</sup> <a name="environment" id="@cfq/cdk.QuickSightStack.property.environment"></a>

```typescript
public readonly environment: string;
```

- *Type:* string

The environment coordinates in which this stack is deployed.

In the form
`aws://account/region`. Use `stack.account` and `stack.region` to obtain
the specific values, no need to parse.

You can use this value to determine if two stacks are targeting the same
environment.

If either `stack.account` or `stack.region` are not concrete values (e.g.
`Aws.ACCOUNT_ID` or `Aws.REGION`) the special strings `unknown-account` and/or
`unknown-region` will be used respectively to indicate this stack is
region/account-agnostic.

---

##### `nested`<sup>Required</sup> <a name="nested" id="@cfq/cdk.QuickSightStack.property.nested"></a>

```typescript
public readonly nested: boolean;
```

- *Type:* boolean

Indicates if this is a nested stack, in which case `parentStack` will include a reference to its parent.

---

##### `notificationArns`<sup>Required</sup> <a name="notificationArns" id="@cfq/cdk.QuickSightStack.property.notificationArns"></a>

```typescript
public readonly notificationArns: string[];
```

- *Type:* string[]

The `AWS::NotificationARNs` pseudo parameter for this stack.

This is a list token that CloudFormation resolves at deployment time to the
notification Amazon Resource Names (ARNs) of the stack. During synthesis it
does not contain the ARNs passed in the `notificationArns` property.

To configure notification ARNs, set the `notificationArns` property when
creating the stack. Adding elements to the returned list does not configure
notifications, and causes a synthesis error if the list is used afterwards.

---

##### `partition`<sup>Required</sup> <a name="partition" id="@cfq/cdk.QuickSightStack.property.partition"></a>

```typescript
public readonly partition: string;
```

- *Type:* string

The partition in which this stack is defined.

---

##### `region`<sup>Required</sup> <a name="region" id="@cfq/cdk.QuickSightStack.property.region"></a>

```typescript
public readonly region: string;
```

- *Type:* string

The AWS region into which this stack will be deployed (e.g. `us-west-2`).

This value is resolved according to the following rules:

1. The value provided to `env.region` when the stack is defined. This can
   either be a concrete region (e.g. `us-west-2`) or the `Aws.REGION`
   token.
3. `Aws.REGION`, which is represents the CloudFormation intrinsic reference
   `{ "Ref": "AWS::Region" }` encoded as a string token.

Preferably, you should use the return value as an opaque string and not
attempt to parse it to implement your logic. If you do, you must first
check that it is a concrete value an not an unresolved token. If this
value is an unresolved token (`Token.isUnresolved(stack.region)` returns
`true`), this implies that the user wishes that this stack will synthesize
into a **region-agnostic template**. In this case, your code should either
fail (throw an error, emit a synth error using `Annotations.of(construct).addError()`) or
implement some other region-agnostic behavior.

---

##### `stackId`<sup>Required</sup> <a name="stackId" id="@cfq/cdk.QuickSightStack.property.stackId"></a>

```typescript
public readonly stackId: string;
```

- *Type:* string

The ID of the stack.

---

*Example*

```typescript
// After resolving, looks like
'arn:aws:cloudformation:us-west-2:123456789012:stack/teststack/51af3dc0-da77-11e4-872e-1234567db123'
```


##### `stackName`<sup>Required</sup> <a name="stackName" id="@cfq/cdk.QuickSightStack.property.stackName"></a>

```typescript
public readonly stackName: string;
```

- *Type:* string

The concrete CloudFormation physical stack name.

This is either the name defined explicitly in the `stackName` prop or
allocated based on the stack's location in the construct tree. Stacks that
are directly defined under the app use their construct `id` as their stack
name. Stacks that are defined deeper within the tree will use a hashed naming
scheme based on the construct path to ensure uniqueness.

If you wish to obtain the deploy-time AWS::StackName intrinsic,
you can use `Aws.STACK_NAME` directly.

---

##### `synthesizer`<sup>Required</sup> <a name="synthesizer" id="@cfq/cdk.QuickSightStack.property.synthesizer"></a>

```typescript
public readonly synthesizer: IStackSynthesizer;
```

- *Type:* aws-cdk-lib.IStackSynthesizer

Synthesis method for this stack.

---

##### `tags`<sup>Required</sup> <a name="tags" id="@cfq/cdk.QuickSightStack.property.tags"></a>

```typescript
public readonly tags: TagManager;
```

- *Type:* aws-cdk-lib.TagManager

Tags to be applied to the stack.

---

##### `templateFile`<sup>Required</sup> <a name="templateFile" id="@cfq/cdk.QuickSightStack.property.templateFile"></a>

```typescript
public readonly templateFile: string;
```

- *Type:* string

The name of the CloudFormation template file emitted to the output directory during synthesis.

Example value: `MyStack.template.json`

---

##### `templateOptions`<sup>Required</sup> <a name="templateOptions" id="@cfq/cdk.QuickSightStack.property.templateOptions"></a>

```typescript
public readonly templateOptions: ITemplateOptions;
```

- *Type:* aws-cdk-lib.ITemplateOptions

Options for CloudFormation template (like version, transform, description).

---

##### `urlSuffix`<sup>Required</sup> <a name="urlSuffix" id="@cfq/cdk.QuickSightStack.property.urlSuffix"></a>

```typescript
public readonly urlSuffix: string;
```

- *Type:* string

The Amazon domain suffix for the region in which this stack is defined.

---

##### `nestedStackParent`<sup>Optional</sup> <a name="nestedStackParent" id="@cfq/cdk.QuickSightStack.property.nestedStackParent"></a>

```typescript
public readonly nestedStackParent: Stack;
```

- *Type:* aws-cdk-lib.Stack

If this is a nested stack, returns its parent stack.

---

##### `nestedStackResource`<sup>Optional</sup> <a name="nestedStackResource" id="@cfq/cdk.QuickSightStack.property.nestedStackResource"></a>

```typescript
public readonly nestedStackResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

If this is a nested stack, this represents its `AWS::CloudFormation::Stack` resource.

`undefined` for top-level (non-nested) stacks.

---

##### `terminationProtection`<sup>Required</sup> <a name="terminationProtection" id="@cfq/cdk.QuickSightStack.property.terminationProtection"></a>

```typescript
public readonly terminationProtection: boolean;
```

- *Type:* boolean

Whether termination protection is enabled for this stack.

---

##### `adapters`<sup>Required</sup> <a name="adapters" id="@cfq/cdk.QuickSightStack.property.adapters"></a>

```typescript
public readonly adapters: QuickSightResourceAdapter[];
```

- *Type:* <a href="#@cfq/cdk.QuickSightResourceAdapter">QuickSightResourceAdapter</a>[]

The adapters, in the order they were created.

---


### QuickSightTheme <a name="QuickSightTheme" id="@cfq/cdk.QuickSightTheme"></a>

Emits a core `Theme` as `AWS::QuickSight::Theme`;

dashboards reference it through the ARN rewrite.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightTheme.Initializer"></a>

```typescript
import { QuickSightTheme } from '@cfq/cdk'

new QuickSightTheme(scope: Construct, id: string, props: QuickSightThemeProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTheme.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTheme.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTheme.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightThemeProps">QuickSightThemeProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightTheme.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightTheme.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightTheme.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightThemeProps">QuickSightThemeProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTheme.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightTheme.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightTheme.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightTheme.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightTheme.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTheme.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightTheme.isConstruct"></a>

```typescript
import { QuickSightTheme } from '@cfq/cdk'

QuickSightTheme.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightTheme.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTheme.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightTheme.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTheme.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTheme.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTheme.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnTheme</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightTheme.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightTheme.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightTheme.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightTheme.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightTheme.property.cfn"></a>

```typescript
public readonly cfn: CfnTheme;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnTheme

---


### QuickSightTopic <a name="QuickSightTopic" id="@cfq/cdk.QuickSightTopic"></a>

Emits a core `Topic` as `AWS::QuickSight::Topic`.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightTopic.Initializer"></a>

```typescript
import { QuickSightTopic } from '@cfq/cdk'

new QuickSightTopic(scope: Construct, id: string, props: QuickSightTopicProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopic.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopic.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopic.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightTopicProps">QuickSightTopicProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightTopic.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightTopic.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightTopic.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightTopicProps">QuickSightTopicProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopic.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightTopic.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightTopic.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightTopic.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightTopic.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopic.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightTopic.isConstruct"></a>

```typescript
import { QuickSightTopic } from '@cfq/cdk'

QuickSightTopic.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightTopic.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopic.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightTopic.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopic.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopic.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopic.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnTopic</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightTopic.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightTopic.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightTopic.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightTopic.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightTopic.property.cfn"></a>

```typescript
public readonly cfn: CfnTopic;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnTopic

---


### QuickSightTopicV2 <a name="QuickSightTopicV2" id="@cfq/cdk.QuickSightTopicV2"></a>

Emits a core `TopicV2` as `AWS::QuickSight::TopicV2`; every data set it binds is a dependency and its ARN is rewritten.

`cfn` is the typed `CfnTopicV2`, built from core's top-level properties; the base renders core's JSON through it, as for
every typed L1, so the template carries what core wrote.

#### Initializers <a name="Initializers" id="@cfq/cdk.QuickSightTopicV2.Initializer"></a>

```typescript
import { QuickSightTopicV2 } from '@cfq/cdk'

new QuickSightTopicV2(scope: Construct, id: string, props: QuickSightTopicV2Props)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.QuickSightTopicV2Props">QuickSightTopicV2Props</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.QuickSightTopicV2.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.QuickSightTopicV2.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="@cfq/cdk.QuickSightTopicV2.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.QuickSightTopicV2Props">QuickSightTopicV2Props</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="@cfq/cdk.QuickSightTopicV2.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.QuickSightTopicV2.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.QuickSightTopicV2.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.QuickSightTopicV2.isConstruct"></a>

```typescript
import { QuickSightTopicV2 } from '@cfq/cdk'

QuickSightTopicV2.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.QuickSightTopicV2.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.property.cfnResource">cfnResource</a></code> | <code>aws-cdk-lib.CfnResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.property.source">source</a></code> | <code>@cfq/core.QuickSightResource</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.property.stack">stack</a></code> | <code>aws-cdk-lib.Stack</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightTopicV2.property.cfn">cfn</a></code> | <code>aws-cdk-lib.aws_quicksight.CfnTopicV2</code> | *No description.* |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.QuickSightTopicV2.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `cfnResource`<sup>Required</sup> <a name="cfnResource" id="@cfq/cdk.QuickSightTopicV2.property.cfnResource"></a>

```typescript
public readonly cfnResource: CfnResource;
```

- *Type:* aws-cdk-lib.CfnResource

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightTopicV2.property.source"></a>

```typescript
public readonly source: QuickSightResource;
```

- *Type:* @cfq/core.QuickSightResource

---

##### `stack`<sup>Required</sup> <a name="stack" id="@cfq/cdk.QuickSightTopicV2.property.stack"></a>

```typescript
public readonly stack: Stack;
```

- *Type:* aws-cdk-lib.Stack

---

##### `cfn`<sup>Required</sup> <a name="cfn" id="@cfq/cdk.QuickSightTopicV2.property.cfn"></a>

```typescript
public readonly cfn: CfnTopicV2;
```

- *Type:* aws-cdk-lib.aws_quicksight.CfnTopicV2

---


### StaticAssets <a name="StaticAssets" id="@cfq/cdk.StaticAssets"></a>

Publishes the `@cfq/widgets` pages through S3 and CloudFront and hands out the URLs that `QuickSightDashboard` substitutes for `${katex_widget_url}`, `${lineage_viewer_url}` and `${formulas_base_url}`.

Layout: the tree `stage()` writes (`static/katex-<12hex>.html`, `static/lineage-<12hex>.html`, the
vendored libraries under `static/`) and `formulas/<slug>-<12hex>.json` for the per-dashboard formula
files. The widget fetches only `../formulas/<slug>-<12hex>.json` relative to its own key, so the two
prefixes must stay siblings.

Access: the buckets are never public. The distribution reads the asset bucket through origin access
control (SigV4 signed by CloudFront, bucket policy scoped to this distribution's ARN). The distribution
itself is reachable from any browser, because QuickSight loads the widget page in the viewer's browser;
it serves only the widget code and the formula files, so attach `webAclId` where that is not acceptable.

#### Initializers <a name="Initializers" id="@cfq/cdk.StaticAssets.Initializer"></a>

```typescript
import { StaticAssets } from '@cfq/cdk'

new StaticAssets(scope: Construct, id: string, props?: StaticAssetsProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.StaticAssets.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#@cfq/cdk.StaticAssets.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#@cfq/cdk.StaticAssets.Initializer.parameter.props">props</a></code> | <code><a href="#@cfq/cdk.StaticAssetsProps">StaticAssetsProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="@cfq/cdk.StaticAssets.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="@cfq/cdk.StaticAssets.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Optional</sup> <a name="props" id="@cfq/cdk.StaticAssets.Initializer.parameter.props"></a>

- *Type:* <a href="#@cfq/cdk.StaticAssetsProps">StaticAssetsProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.StaticAssets.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#@cfq/cdk.StaticAssets.with">with</a></code> | Applies one or more mixins to this construct. |
| <code><a href="#@cfq/cdk.StaticAssets.addDashboardFormulas">addDashboardFormulas</a></code> | Publish the formula file of one dashboard that `DashboardFamilyBuilder` built: pass an element of `toDashboards()` as it is. |
| <code><a href="#@cfq/cdk.StaticAssets.addFormulaJson">addFormulaJson</a></code> | Publish one raw formula body as `formulas/<FormulaFile.fileName(name, body)>` and return the widget URL that renders it. Use `addDashboardFormulas` for a builder's output; this method is for a body you produced yourself. `name` is the dashboard's name and `body` its payload; the file is named by core's `FormulaFile.fileName`, the one implementation every package shares, and its bytes are `FormulaFile.serialize(body)`, the bytes the name's hash was taken over. |

---

##### `toString` <a name="toString" id="@cfq/cdk.StaticAssets.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="@cfq/cdk.StaticAssets.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="@cfq/cdk.StaticAssets.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

##### `addDashboardFormulas` <a name="addDashboardFormulas" id="@cfq/cdk.StaticAssets.addDashboardFormulas"></a>

```typescript
public addDashboardFormulas(output: FamilyDashboardOutput): void
```

Publish the formula file of one dashboard that `DashboardFamilyBuilder` built: pass an element of `toDashboards()` as it is.

The file is uploaded as `formulas/<output.formulaFileName>` with the bytes that
name's hash was taken over, so it is the file the dashboard definition's `ContentUrl` already names. This is
the method to use from every language. The file name does not depend on member order (core serializes with
sorted keys), so an output that went to another language and came back, rebuilt in that language's member
order, names the same file.

Refused, by dashboard name, when `FormulaFile.fileName(output.name, output.formulaPayload)` is not
`output.formulaFileName`: the payload was edited after the builder named it, and the dashboard would point
at a file that is never uploaded. Refused too when the payload holds a CDK token (a value that resolves only
at deploy time), because the hash would cover the token's placeholder text.

###### `output`<sup>Required</sup> <a name="output" id="@cfq/cdk.StaticAssets.addDashboardFormulas.parameter.output"></a>

- *Type:* @cfq/core.FamilyDashboardOutput

---

##### `addFormulaJson` <a name="addFormulaJson" id="@cfq/cdk.StaticAssets.addFormulaJson"></a>

```typescript
public addFormulaJson(name: string, body: {[ key: string ]: any}): string
```

Publish one raw formula body as `formulas/<FormulaFile.fileName(name, body)>` and return the widget URL that renders it. Use `addDashboardFormulas` for a builder's output; this method is for a body you produced yourself. `name` is the dashboard's name and `body` its payload; the file is named by core's `FormulaFile.fileName`, the one implementation every package shares, and its bytes are `FormulaFile.serialize(body)`, the bytes the name's hash was taken over.

The body takes resolved values: a CDK token anywhere in it (a string, list or number token, or a `Lazy` or
other `IResolvable` value) is refused, naming the member, because the hash would cover the token's
placeholder text while the upload carries the deploy-time value.

###### `name`<sup>Required</sup> <a name="name" id="@cfq/cdk.StaticAssets.addFormulaJson.parameter.name"></a>

- *Type:* string

---

###### `body`<sup>Required</sup> <a name="body" id="@cfq/cdk.StaticAssets.addFormulaJson.parameter.body"></a>

- *Type:* {[ key: string ]: any}

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.StaticAssets.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="@cfq/cdk.StaticAssets.isConstruct"></a>

```typescript
import { StaticAssets } from '@cfq/cdk'

StaticAssets.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="@cfq/cdk.StaticAssets.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.StaticAssets.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#@cfq/cdk.StaticAssets.property.bucket">bucket</a></code> | <code>aws-cdk-lib.aws_s3.IBucket</code> | *No description.* |
| <code><a href="#@cfq/cdk.StaticAssets.property.deployment">deployment</a></code> | <code>aws-cdk-lib.aws_s3_deployment.BucketDeployment</code> | The deployment that uploads the widget pages under `static/`. |
| <code><a href="#@cfq/cdk.StaticAssets.property.distribution">distribution</a></code> | <code>aws-cdk-lib.aws_cloudfront.Distribution</code> | *No description.* |
| <code><a href="#@cfq/cdk.StaticAssets.property.formulasBaseUrl">formulasBaseUrl</a></code> | <code>string</code> | `https://<domain>/formulas/`, the prefix the per-dashboard formula files are written under. |
| <code><a href="#@cfq/cdk.StaticAssets.property.lineageViewerUrl">lineageViewerUrl</a></code> | <code>string</code> | `https://<domain>/static/lineage-<12hex>.html`. |
| <code><a href="#@cfq/cdk.StaticAssets.property.logBucket">logBucket</a></code> | <code>aws-cdk-lib.aws_s3.IBucket</code> | *No description.* |
| <code><a href="#@cfq/cdk.StaticAssets.property.widgetUrl">widgetUrl</a></code> | <code>string</code> | `https://<domain>/static/katex-<12hex>.html`; a token unless `domainNames` is given. |

---

##### `node`<sup>Required</sup> <a name="node" id="@cfq/cdk.StaticAssets.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `bucket`<sup>Required</sup> <a name="bucket" id="@cfq/cdk.StaticAssets.property.bucket"></a>

```typescript
public readonly bucket: IBucket;
```

- *Type:* aws-cdk-lib.aws_s3.IBucket

---

##### `deployment`<sup>Required</sup> <a name="deployment" id="@cfq/cdk.StaticAssets.property.deployment"></a>

```typescript
public readonly deployment: BucketDeployment;
```

- *Type:* aws-cdk-lib.aws_s3_deployment.BucketDeployment

The deployment that uploads the widget pages under `static/`.

A dashboard whose definition names a page
depends on it (`node.addDependency(assets.deployment)`), so the page exists before the dashboard is created.

---

##### `distribution`<sup>Required</sup> <a name="distribution" id="@cfq/cdk.StaticAssets.property.distribution"></a>

```typescript
public readonly distribution: Distribution;
```

- *Type:* aws-cdk-lib.aws_cloudfront.Distribution

---

##### `formulasBaseUrl`<sup>Required</sup> <a name="formulasBaseUrl" id="@cfq/cdk.StaticAssets.property.formulasBaseUrl"></a>

```typescript
public readonly formulasBaseUrl: string;
```

- *Type:* string

`https://<domain>/formulas/`, the prefix the per-dashboard formula files are written under.

---

##### `lineageViewerUrl`<sup>Required</sup> <a name="lineageViewerUrl" id="@cfq/cdk.StaticAssets.property.lineageViewerUrl"></a>

```typescript
public readonly lineageViewerUrl: string;
```

- *Type:* string

`https://<domain>/static/lineage-<12hex>.html`.

---

##### `logBucket`<sup>Required</sup> <a name="logBucket" id="@cfq/cdk.StaticAssets.property.logBucket"></a>

```typescript
public readonly logBucket: IBucket;
```

- *Type:* aws-cdk-lib.aws_s3.IBucket

---

##### `widgetUrl`<sup>Required</sup> <a name="widgetUrl" id="@cfq/cdk.StaticAssets.property.widgetUrl"></a>

```typescript
public readonly widgetUrl: string;
```

- *Type:* string

`https://<domain>/static/katex-<12hex>.html`; a token unless `domainNames` is given.

---


## Structs <a name="Structs" id="Structs"></a>

### LineageUrlProps <a name="LineageUrlProps" id="@cfq/cdk.LineageUrlProps"></a>

What the adapter needs to build the swimlane URL for `${lineage_viewer_url}`.

#### Initializer <a name="Initializer" id="@cfq/cdk.LineageUrlProps.Initializer"></a>

```typescript
import { LineageUrlProps } from '@cfq/cdk'

const lineageUrlProps: LineageUrlProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.LineageUrlProps.property.payload">payload</a></code> | <code>@cfq/core.FormulaPayloadBody</code> | The formula payload body core built for this dashboard, `FamilyDashboardOutput.formulaPayload`; its `d` entries are the swimlane's. It carries exactly one dashboard, whose id the swimlane is drawn for. |
| <code><a href="#@cfq/cdk.LineageUrlProps.property.assumedViewerUrlLength">assumedViewerUrlLength</a></code> | <code>number</code> | The length the token in the viewer page URL expands to at deploy (a default distribution domain is unknown until then); |
| <code><a href="#@cfq/cdk.LineageUrlProps.property.datasetNames">datasetNames</a></code> | <code>{[ key: string ]: string}</code> | The lanes to draw and their titles, as `lineagePayload()` reads `datasetNames`. |

---

##### `payload`<sup>Required</sup> <a name="payload" id="@cfq/cdk.LineageUrlProps.property.payload"></a>

```typescript
public readonly payload: FormulaPayloadBody;
```

- *Type:* @cfq/core.FormulaPayloadBody

The formula payload body core built for this dashboard, `FamilyDashboardOutput.formulaPayload`; its `d` entries are the swimlane's. It carries exactly one dashboard, whose id the swimlane is drawn for.

---

##### `assumedViewerUrlLength`<sup>Optional</sup> <a name="assumedViewerUrlLength" id="@cfq/cdk.LineageUrlProps.property.assumedViewerUrlLength"></a>

```typescript
public readonly assumedViewerUrlLength: number;
```

- *Type:* number

The length the token in the viewer page URL expands to at deploy (a default distribution domain is unknown until then);

`budget()` and `url()` add it to the URL's literal parts. Default: the length of a `<14-character label>.cloudfront.net`
domain. Not read when `domainNames` makes the viewer URL a literal.

---

##### `datasetNames`<sup>Optional</sup> <a name="datasetNames" id="@cfq/cdk.LineageUrlProps.property.datasetNames"></a>

```typescript
public readonly datasetNames: {[ key: string ]: string};
```

- *Type:* {[ key: string ]: string}

The lanes to draw and their titles, as `lineagePayload()` reads `datasetNames`.

Default: every entry whose dashboard is this one, titled as the body has it.

---

### QuickSightAnalysisProps <a name="QuickSightAnalysisProps" id="@cfq/cdk.QuickSightAnalysisProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightAnalysisProps.Initializer"></a>

```typescript
import { QuickSightAnalysisProps } from '@cfq/cdk'

const quickSightAnalysisProps: QuickSightAnalysisProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightAnalysisProps.property.source">source</a></code> | <code>@cfq/core.Analysis</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightAnalysisProps.property.source"></a>

```typescript
public readonly source: Analysis;
```

- *Type:* @cfq/core.Analysis

---

### QuickSightDashboardProps <a name="QuickSightDashboardProps" id="@cfq/cdk.QuickSightDashboardProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightDashboardProps.Initializer"></a>

```typescript
import { QuickSightDashboardProps } from '@cfq/cdk'

const quickSightDashboardProps: QuickSightDashboardProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDashboardProps.property.source">source</a></code> | <code>@cfq/core.Dashboard</code> | *No description.* |
| <code><a href="#@cfq/cdk.QuickSightDashboardProps.property.consoleUrlPattern">consoleUrlPattern</a></code> | <code>string</code> | Console URL pattern with `${region}`, `${partition}`, `${account}` and `${id}`; |
| <code><a href="#@cfq/cdk.QuickSightDashboardProps.property.lineage">lineage</a></code> | <code><a href="#@cfq/cdk.LineageUrlProps">LineageUrlProps</a></code> | Builds the swimlane URL that replaces `${lineage_viewer_url}`: the viewer page from `staticAssets` plus the `#v=1&l=` fragment `lineagePayload(payload, <the payload's dashboard id>, datasetNames).url()` encodes. Required when the definition carries that placeholder; a `budget().tight` result is a synth warning and a URL past 2048 characters fails synth (`ContentUrlTooLongError`). |
| <code><a href="#@cfq/cdk.QuickSightDashboardProps.property.placeholders">placeholders</a></code> | <code>{[ key: string ]: string}</code> | Further `${name}` placeholders and their values, `${logo_html_url}` among them. |
| <code><a href="#@cfq/cdk.QuickSightDashboardProps.property.staticAssets">staticAssets</a></code> | <code><a href="#@cfq/cdk.StaticAssets">StaticAssets</a></code> | Supplies `${katex_widget_url}`, `${formulas_base_url}` and, with `lineage`, `${lineage_viewer_url}`. |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightDashboardProps.property.source"></a>

```typescript
public readonly source: Dashboard;
```

- *Type:* @cfq/core.Dashboard

---

##### `consoleUrlPattern`<sup>Optional</sup> <a name="consoleUrlPattern" id="@cfq/cdk.QuickSightDashboardProps.property.consoleUrlPattern"></a>

```typescript
public readonly consoleUrlPattern: string;
```

- *Type:* string

Console URL pattern with `${region}`, `${partition}`, `${account}` and `${id}`;

supplies `${dashboard_self_url}`.
Precedence: this prop, then the source's `QuickSightApp.consoleUrlPattern`, then `CdkConstants.DEFAULT_CONSOLE_URL_PATTERN`.

---

##### `lineage`<sup>Optional</sup> <a name="lineage" id="@cfq/cdk.QuickSightDashboardProps.property.lineage"></a>

```typescript
public readonly lineage: LineageUrlProps;
```

- *Type:* <a href="#@cfq/cdk.LineageUrlProps">LineageUrlProps</a>

Builds the swimlane URL that replaces `${lineage_viewer_url}`: the viewer page from `staticAssets` plus the `#v=1&l=` fragment `lineagePayload(payload, <the payload's dashboard id>, datasetNames).url()` encodes. Required when the definition carries that placeholder; a `budget().tight` result is a synth warning and a URL past 2048 characters fails synth (`ContentUrlTooLongError`).

---

##### `placeholders`<sup>Optional</sup> <a name="placeholders" id="@cfq/cdk.QuickSightDashboardProps.property.placeholders"></a>

```typescript
public readonly placeholders: {[ key: string ]: string};
```

- *Type:* {[ key: string ]: string}

Further `${name}` placeholders and their values, `${logo_html_url}` among them.

---

##### `staticAssets`<sup>Optional</sup> <a name="staticAssets" id="@cfq/cdk.QuickSightDashboardProps.property.staticAssets"></a>

```typescript
public readonly staticAssets: StaticAssets;
```

- *Type:* <a href="#@cfq/cdk.StaticAssets">StaticAssets</a>

Supplies `${katex_widget_url}`, `${formulas_base_url}` and, with `lineage`, `${lineage_viewer_url}`.

Required when the definition uses any of them.

---

### QuickSightDataSetProps <a name="QuickSightDataSetProps" id="@cfq/cdk.QuickSightDataSetProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightDataSetProps.Initializer"></a>

```typescript
import { QuickSightDataSetProps } from '@cfq/cdk'

const quickSightDataSetProps: QuickSightDataSetProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSetProps.property.source">source</a></code> | <code>@cfq/core.DataSet</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightDataSetProps.property.source"></a>

```typescript
public readonly source: DataSet;
```

- *Type:* @cfq/core.DataSet

---

### QuickSightDataSourceProps <a name="QuickSightDataSourceProps" id="@cfq/cdk.QuickSightDataSourceProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightDataSourceProps.Initializer"></a>

```typescript
import { QuickSightDataSourceProps } from '@cfq/cdk'

const quickSightDataSourceProps: QuickSightDataSourceProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightDataSourceProps.property.source">source</a></code> | <code>@cfq/core.DataSource</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightDataSourceProps.property.source"></a>

```typescript
public readonly source: DataSource;
```

- *Type:* @cfq/core.DataSource

---

### QuickSightFlowProps <a name="QuickSightFlowProps" id="@cfq/cdk.QuickSightFlowProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightFlowProps.Initializer"></a>

```typescript
import { QuickSightFlowProps } from '@cfq/cdk'

const quickSightFlowProps: QuickSightFlowProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFlowProps.property.source">source</a></code> | <code>@cfq/core.Flow</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightFlowProps.property.source"></a>

```typescript
public readonly source: Flow;
```

- *Type:* @cfq/core.Flow

---

### QuickSightFolderProps <a name="QuickSightFolderProps" id="@cfq/cdk.QuickSightFolderProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightFolderProps.Initializer"></a>

```typescript
import { QuickSightFolderProps } from '@cfq/cdk'

const quickSightFolderProps: QuickSightFolderProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightFolderProps.property.source">source</a></code> | <code>@cfq/core.Folder</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightFolderProps.property.source"></a>

```typescript
public readonly source: Folder;
```

- *Type:* @cfq/core.Folder

---

### QuickSightRefreshScheduleProps <a name="QuickSightRefreshScheduleProps" id="@cfq/cdk.QuickSightRefreshScheduleProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightRefreshScheduleProps.Initializer"></a>

```typescript
import { QuickSightRefreshScheduleProps } from '@cfq/cdk'

const quickSightRefreshScheduleProps: QuickSightRefreshScheduleProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightRefreshScheduleProps.property.source">source</a></code> | <code>@cfq/core.RefreshSchedule</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightRefreshScheduleProps.property.source"></a>

```typescript
public readonly source: RefreshSchedule;
```

- *Type:* @cfq/core.RefreshSchedule

---

### QuickSightSpaceProps <a name="QuickSightSpaceProps" id="@cfq/cdk.QuickSightSpaceProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightSpaceProps.Initializer"></a>

```typescript
import { QuickSightSpaceProps } from '@cfq/cdk'

const quickSightSpaceProps: QuickSightSpaceProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightSpaceProps.property.source">source</a></code> | <code>@cfq/core.Space</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightSpaceProps.property.source"></a>

```typescript
public readonly source: Space;
```

- *Type:* @cfq/core.Space

---

### QuickSightStackProps <a name="QuickSightStackProps" id="@cfq/cdk.QuickSightStackProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightStackProps.Initializer"></a>

```typescript
import { QuickSightStackProps } from '@cfq/cdk'

const quickSightStackProps: QuickSightStackProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.analyticsReporting">analyticsReporting</a></code> | <code>boolean</code> | Include runtime versioning information in this Stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.crossRegionReferences">crossRegionReferences</a></code> | <code>boolean</code> | Enable this flag to allow native cross region stack references. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.description">description</a></code> | <code>string</code> | A description of the stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.env">env</a></code> | <code>aws-cdk-lib.Environment</code> | The AWS environment (account/region) where this stack will be deployed. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.notificationArns">notificationArns</a></code> | <code>string[]</code> | SNS Topic ARNs that will receive stack events. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.permissionsBoundary">permissionsBoundary</a></code> | <code>aws-cdk-lib.PermissionsBoundary</code> | Options for applying a permissions boundary to all IAM Roles and Users created within this Stage. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.propertyInjectors">propertyInjectors</a></code> | <code>aws-cdk-lib.IPropertyInjector[]</code> | A list of IPropertyInjector attached to this Stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.stackName">stackName</a></code> | <code>string</code> | Name to deploy the stack with. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.suppressTemplateIndentation">suppressTemplateIndentation</a></code> | <code>boolean</code> | Enable this flag to suppress indentation in generated CloudFormation templates. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.synthesizer">synthesizer</a></code> | <code>aws-cdk-lib.IStackSynthesizer</code> | Synthesis method to use while deploying this stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.tags">tags</a></code> | <code>{[ key: string ]: string}</code> | Tags that will be applied to the Stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.terminationProtection">terminationProtection</a></code> | <code>boolean</code> | Whether to enable termination protection for this stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.app">app</a></code> | <code>@cfq/core.QuickSightApp</code> | The core app whose every resource becomes a CloudFormation resource of this stack. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.consoleUrlPattern">consoleUrlPattern</a></code> | <code>string</code> | Passed to every dashboard adapter. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.lineage">lineage</a></code> | <code>{[ key: string ]: <a href="#@cfq/cdk.LineageUrlProps">LineageUrlProps</a>}</code> | The swimlane payload per dashboard, keyed by the dashboard's `resourceId`; |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.placeholders">placeholders</a></code> | <code>{[ key: string ]: string}</code> | Passed to every dashboard adapter. |
| <code><a href="#@cfq/cdk.QuickSightStackProps.property.staticAssets">staticAssets</a></code> | <code><a href="#@cfq/cdk.StaticAssets">StaticAssets</a></code> | Passed to every dashboard adapter. |

---

##### `analyticsReporting`<sup>Optional</sup> <a name="analyticsReporting" id="@cfq/cdk.QuickSightStackProps.property.analyticsReporting"></a>

```typescript
public readonly analyticsReporting: boolean;
```

- *Type:* boolean
- *Default:* `analyticsReporting` setting of containing `App`, or value of 'aws:cdk:version-reporting' context key

Include runtime versioning information in this Stack.

---

##### `crossRegionReferences`<sup>Optional</sup> <a name="crossRegionReferences" id="@cfq/cdk.QuickSightStackProps.property.crossRegionReferences"></a>

```typescript
public readonly crossRegionReferences: boolean;
```

- *Type:* boolean
- *Default:* false

Enable this flag to allow native cross region stack references.

Enabling this will create a CloudFormation custom resource
in both the producing stack and consuming stack in order to perform the export/import

This feature is currently experimental

---

##### `description`<sup>Optional</sup> <a name="description" id="@cfq/cdk.QuickSightStackProps.property.description"></a>

```typescript
public readonly description: string;
```

- *Type:* string
- *Default:* No description.

A description of the stack.

---

##### `env`<sup>Optional</sup> <a name="env" id="@cfq/cdk.QuickSightStackProps.property.env"></a>

```typescript
public readonly env: Environment;
```

- *Type:* aws-cdk-lib.Environment
- *Default:* The environment of the containing `Stage` if available, otherwise create the stack will be environment-agnostic.

The AWS environment (account/region) where this stack will be deployed.

Set the `region`/`account` fields of `env` to either a concrete value to
select the indicated environment (recommended for production stacks), or to
the values of environment variables
`CDK_DEFAULT_REGION`/`CDK_DEFAULT_ACCOUNT` to let the target environment
depend on the AWS credentials/configuration that the CDK CLI is executed
under (recommended for development stacks).

If the `Stack` is instantiated inside a `Stage`, any undefined
`region`/`account` fields from `env` will default to the same field on the
encompassing `Stage`, if configured there.

If either `region` or `account` are not set nor inherited from `Stage`, the
Stack will be considered "*environment-agnostic*"". Environment-agnostic
stacks can be deployed to any environment but may not be able to take
advantage of all features of the CDK. For example, they will not be able to
use environmental context lookups such as `ec2.Vpc.fromLookup` and will not
automatically translate Service Principals to the right format based on the
environment's AWS partition, and other such enhancements.

---

*Example*

```typescript
// Use a concrete account and region to deploy this stack to:
// `.account` and `.region` will simply return these values.
new Stack(app, 'Stack1', {
  env: {
    account: '123456789012',
    region: 'us-east-1'
  },
});

// Use the CLI's current credentials to determine the target environment:
// `.account` and `.region` will reflect the account+region the CLI
// is configured to use (based on the user CLI credentials)
new Stack(app, 'Stack2', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION
  },
});

// Define multiple stacks stage associated with an environment
const myStage = new Stage(app, 'MyStage', {
  env: {
    account: '123456789012',
    region: 'us-east-1'
  }
});

// both of these stacks will use the stage's account/region:
// `.account` and `.region` will resolve to the concrete values as above
new MyStack(myStage, 'Stack1');
new YourStack(myStage, 'Stack2');

// Define an environment-agnostic stack:
// `.account` and `.region` will resolve to `{ "Ref": "AWS::AccountId" }` and `{ "Ref": "AWS::Region" }` respectively.
// which will only resolve to actual values by CloudFormation during deployment.
new MyStack(app, 'Stack1');
```


##### `notificationArns`<sup>Optional</sup> <a name="notificationArns" id="@cfq/cdk.QuickSightStackProps.property.notificationArns"></a>

```typescript
public readonly notificationArns: string[];
```

- *Type:* string[]
- *Default:* no notification arns.

SNS Topic ARNs that will receive stack events.

---

##### `permissionsBoundary`<sup>Optional</sup> <a name="permissionsBoundary" id="@cfq/cdk.QuickSightStackProps.property.permissionsBoundary"></a>

```typescript
public readonly permissionsBoundary: PermissionsBoundary;
```

- *Type:* aws-cdk-lib.PermissionsBoundary
- *Default:* no permissions boundary is applied

Options for applying a permissions boundary to all IAM Roles and Users created within this Stage.

---

##### `propertyInjectors`<sup>Optional</sup> <a name="propertyInjectors" id="@cfq/cdk.QuickSightStackProps.property.propertyInjectors"></a>

```typescript
public readonly propertyInjectors: IPropertyInjector[];
```

- *Type:* aws-cdk-lib.IPropertyInjector[]
- *Default:* no PropertyInjectors

A list of IPropertyInjector attached to this Stack.

---

##### `stackName`<sup>Optional</sup> <a name="stackName" id="@cfq/cdk.QuickSightStackProps.property.stackName"></a>

```typescript
public readonly stackName: string;
```

- *Type:* string
- *Default:* Derived from construct path.

Name to deploy the stack with.

---

##### `suppressTemplateIndentation`<sup>Optional</sup> <a name="suppressTemplateIndentation" id="@cfq/cdk.QuickSightStackProps.property.suppressTemplateIndentation"></a>

```typescript
public readonly suppressTemplateIndentation: boolean;
```

- *Type:* boolean
- *Default:* the value of `@aws-cdk/core:suppressTemplateIndentation`, or `false` if that is not set.

Enable this flag to suppress indentation in generated CloudFormation templates.

If not specified, the value of the `@aws-cdk/core:suppressTemplateIndentation`
context key will be used. If that is not specified, then the
default value `false` will be used.

---

##### `synthesizer`<sup>Optional</sup> <a name="synthesizer" id="@cfq/cdk.QuickSightStackProps.property.synthesizer"></a>

```typescript
public readonly synthesizer: IStackSynthesizer;
```

- *Type:* aws-cdk-lib.IStackSynthesizer
- *Default:* The synthesizer specified on `App`, or `DefaultStackSynthesizer` otherwise.

Synthesis method to use while deploying this stack.

The Stack Synthesizer controls aspects of synthesis and deployment,
like how assets are referenced and what IAM roles to use. For more
information, see the README of the main CDK package.

If not specified, the `defaultStackSynthesizer` from `App` will be used.
If that is not specified, `DefaultStackSynthesizer` is used if
`@aws-cdk/core:newStyleStackSynthesis` is set to `true` or the CDK major
version is v2. In CDK v1 `LegacyStackSynthesizer` is the default if no
other synthesizer is specified.

---

##### `tags`<sup>Optional</sup> <a name="tags" id="@cfq/cdk.QuickSightStackProps.property.tags"></a>

```typescript
public readonly tags: {[ key: string ]: string};
```

- *Type:* {[ key: string ]: string}
- *Default:* {}

Tags that will be applied to the Stack.

These tags are applied to the CloudFormation Stack itself. They will not
appear in the CloudFormation template.

However, at deployment time, CloudFormation will apply these tags to all
resources in the stack that support tagging. You will not be able to exempt
resources from tagging (using the `excludeResourceTypes` property of
`Tags.of(...).add()`) for tags applied in this way.

---

##### `terminationProtection`<sup>Optional</sup> <a name="terminationProtection" id="@cfq/cdk.QuickSightStackProps.property.terminationProtection"></a>

```typescript
public readonly terminationProtection: boolean;
```

- *Type:* boolean
- *Default:* false

Whether to enable termination protection for this stack.

---

##### `app`<sup>Required</sup> <a name="app" id="@cfq/cdk.QuickSightStackProps.property.app"></a>

```typescript
public readonly app: QuickSightApp;
```

- *Type:* @cfq/core.QuickSightApp

The core app whose every resource becomes a CloudFormation resource of this stack.

---

##### `consoleUrlPattern`<sup>Optional</sup> <a name="consoleUrlPattern" id="@cfq/cdk.QuickSightStackProps.property.consoleUrlPattern"></a>

```typescript
public readonly consoleUrlPattern: string;
```

- *Type:* string

Passed to every dashboard adapter.

---

##### `lineage`<sup>Optional</sup> <a name="lineage" id="@cfq/cdk.QuickSightStackProps.property.lineage"></a>

```typescript
public readonly lineage: {[ key: string ]: LineageUrlProps};
```

- *Type:* {[ key: string ]: <a href="#@cfq/cdk.LineageUrlProps">LineageUrlProps</a>}

The swimlane payload per dashboard, keyed by the dashboard's `resourceId`;

each entry is passed to that
dashboard's adapter as `lineage`.

---

##### `placeholders`<sup>Optional</sup> <a name="placeholders" id="@cfq/cdk.QuickSightStackProps.property.placeholders"></a>

```typescript
public readonly placeholders: {[ key: string ]: string};
```

- *Type:* {[ key: string ]: string}

Passed to every dashboard adapter.

---

##### `staticAssets`<sup>Optional</sup> <a name="staticAssets" id="@cfq/cdk.QuickSightStackProps.property.staticAssets"></a>

```typescript
public readonly staticAssets: StaticAssets;
```

- *Type:* <a href="#@cfq/cdk.StaticAssets">StaticAssets</a>

Passed to every dashboard adapter.

---

### QuickSightThemeProps <a name="QuickSightThemeProps" id="@cfq/cdk.QuickSightThemeProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightThemeProps.Initializer"></a>

```typescript
import { QuickSightThemeProps } from '@cfq/cdk'

const quickSightThemeProps: QuickSightThemeProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightThemeProps.property.source">source</a></code> | <code>@cfq/core.Theme</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightThemeProps.property.source"></a>

```typescript
public readonly source: Theme;
```

- *Type:* @cfq/core.Theme

---

### QuickSightTopicProps <a name="QuickSightTopicProps" id="@cfq/cdk.QuickSightTopicProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightTopicProps.Initializer"></a>

```typescript
import { QuickSightTopicProps } from '@cfq/cdk'

const quickSightTopicProps: QuickSightTopicProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopicProps.property.source">source</a></code> | <code>@cfq/core.Topic</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightTopicProps.property.source"></a>

```typescript
public readonly source: Topic;
```

- *Type:* @cfq/core.Topic

---

### QuickSightTopicV2Props <a name="QuickSightTopicV2Props" id="@cfq/cdk.QuickSightTopicV2Props"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.QuickSightTopicV2Props.Initializer"></a>

```typescript
import { QuickSightTopicV2Props } from '@cfq/cdk'

const quickSightTopicV2Props: QuickSightTopicV2Props = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.QuickSightTopicV2Props.property.source">source</a></code> | <code>@cfq/core.TopicV2</code> | *No description.* |

---

##### `source`<sup>Required</sup> <a name="source" id="@cfq/cdk.QuickSightTopicV2Props.property.source"></a>

```typescript
public readonly source: TopicV2;
```

- *Type:* @cfq/core.TopicV2

---

### StaticAssetsProps <a name="StaticAssetsProps" id="@cfq/cdk.StaticAssetsProps"></a>

#### Initializer <a name="Initializer" id="@cfq/cdk.StaticAssetsProps.Initializer"></a>

```typescript
import { StaticAssetsProps } from '@cfq/cdk'

const staticAssetsProps: StaticAssetsProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.assetDirectory">assetDirectory</a></code> | <code>string</code> | Directory `stage()` from `@cfq/widgets` writes the deployable tree into (`static/`, `formulas/`). |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.bucket">bucket</a></code> | <code>aws-cdk-lib.aws_s3.IBucket</code> | Bucket to publish into. |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.certificate">certificate</a></code> | <code>aws-cdk-lib.aws_certificatemanager.ICertificate</code> | ACM certificate (us-east-1) for `domainNames`. |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.domainNames">domainNames</a></code> | <code>string[]</code> | Alternate domain names for the distribution. |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.geoRestriction">geoRestriction</a></code> | <code>aws-cdk-lib.aws_cloudfront.GeoRestriction</code> | Countries the distribution serves or refuses (`GeoRestriction.allowlist('US', 'CA')`). Default: none, so cdk-nag reports AwsSolutions-CFR1; set it when every dashboard reader is inside a known set of countries. |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.logBucket">logBucket</a></code> | <code>aws-cdk-lib.aws_s3.IBucket</code> | Bucket for S3 and CloudFront access logs. |
| <code><a href="#@cfq/cdk.StaticAssetsProps.property.webAclId">webAclId</a></code> | <code>string</code> | WAF web ACL ARN to attach to the distribution. |

---

##### `assetDirectory`<sup>Optional</sup> <a name="assetDirectory" id="@cfq/cdk.StaticAssetsProps.property.assetDirectory"></a>

```typescript
public readonly assetDirectory: string;
```

- *Type:* string

Directory `stage()` from `@cfq/widgets` writes the deployable tree into (`static/`, `formulas/`).

Default: a fresh temporary directory.

---

##### `bucket`<sup>Optional</sup> <a name="bucket" id="@cfq/cdk.StaticAssetsProps.property.bucket"></a>

```typescript
public readonly bucket: IBucket;
```

- *Type:* aws-cdk-lib.aws_s3.IBucket

Bucket to publish into.

Default: a new bucket with public access blocked, SSL enforced, S3-managed encryption.
An imported bucket (`Bucket.fromBucketName` and the like) gets no bucket policy from this construct: grant the
distribution's origin access control read on it yourself, or the pages return 403.
No bucket is pruned, a supplied one or the one this construct creates: the deployments add their
content-hashed files and delete nothing. Several `StaticAssets` (two stages, two stacks) can share one bucket
without removing each other's files, and a dashboard deployed from an earlier version of the formulas keeps
the file its definition names: the dashboards live in a stack that deploys after this one, so a prune here
would delete the old file while the live dashboard still points at it (404 until the dashboard stack
updates, and for good if that update rolls back). Stale files stay until you remove them.

---

##### `certificate`<sup>Optional</sup> <a name="certificate" id="@cfq/cdk.StaticAssetsProps.property.certificate"></a>

```typescript
public readonly certificate: ICertificate;
```

- *Type:* aws-cdk-lib.aws_certificatemanager.ICertificate

ACM certificate (us-east-1) for `domainNames`.

Required when `domainNames` is given.

---

##### `domainNames`<sup>Optional</sup> <a name="domainNames" id="@cfq/cdk.StaticAssetsProps.property.domainNames"></a>

```typescript
public readonly domainNames: string[];
```

- *Type:* string[]

Alternate domain names for the distribution.

Required when `certificate` is given. The URLs this construct
hands out use the first entry that is not a wildcard (`*.example.com` names no host a browser can fetch).

---

##### `geoRestriction`<sup>Optional</sup> <a name="geoRestriction" id="@cfq/cdk.StaticAssetsProps.property.geoRestriction"></a>

```typescript
public readonly geoRestriction: GeoRestriction;
```

- *Type:* aws-cdk-lib.aws_cloudfront.GeoRestriction

Countries the distribution serves or refuses (`GeoRestriction.allowlist('US', 'CA')`). Default: none, so cdk-nag reports AwsSolutions-CFR1; set it when every dashboard reader is inside a known set of countries.

---

##### `logBucket`<sup>Optional</sup> <a name="logBucket" id="@cfq/cdk.StaticAssetsProps.property.logBucket"></a>

```typescript
public readonly logBucket: IBucket;
```

- *Type:* aws-cdk-lib.aws_s3.IBucket

Bucket for S3 and CloudFront access logs.

Default: a new bucket; it is the one bucket that is not itself logged.
A caller-provided bucket needs `objectOwnership: ObjectOwnership.OBJECT_WRITER` (CloudFront standard logging
writes with ACLs, which `BUCKET_OWNER_ENFORCED` forbids).

---

##### `webAclId`<sup>Optional</sup> <a name="webAclId" id="@cfq/cdk.StaticAssetsProps.property.webAclId"></a>

```typescript
public readonly webAclId: string;
```

- *Type:* string

WAF web ACL ARN to attach to the distribution.

Default: none.

---

## Classes <a name="Classes" id="Classes"></a>

### CdkConstants <a name="CdkConstants" id="@cfq/cdk.CdkConstants"></a>

The package's string constants, as statics: jsii puts only classes, interfaces and enums into the assembly, so a module-level `export const` would never reach the Python, Java, .NET or Go targets.




#### Constants <a name="Constants" id="Constants"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.CdkConstants.property.DASHBOARD_SELF_URL_PLACEHOLDER">DASHBOARD_SELF_URL_PLACEHOLDER</a></code> | <code>string</code> | Replaced by the dashboard's own console URL, for cross-sheet links in text boxes. |
| <code><a href="#@cfq/cdk.CdkConstants.property.DEFAULT_CONSOLE_URL_PATTERN">DEFAULT_CONSOLE_URL_PATTERN</a></code> | <code>string</code> | Core's default console URL pattern (`${region}`, `${partition}`, `${account}`, `${id}`), re-exported with the same value. |
| <code><a href="#@cfq/cdk.CdkConstants.property.FORMULAS_BASE_URL_PLACEHOLDER">FORMULAS_BASE_URL_PLACEHOLDER</a></code> | <code>string</code> | Replaced by `StaticAssets.formulasBaseUrl`, for a `ContentUrl` that names a formula file by absolute URL. |
| <code><a href="#@cfq/cdk.CdkConstants.property.FORMULAS_PREFIX">FORMULAS_PREFIX</a></code> | <code>string</code> | Key prefix of the per-dashboard formula JSON files the KaTeX widget fetches. |
| <code><a href="#@cfq/cdk.CdkConstants.property.KATEX_WIDGET_URL_PLACEHOLDER">KATEX_WIDGET_URL_PLACEHOLDER</a></code> | <code>string</code> | Replaced by `StaticAssets.widgetUrl`. Appears in `CustomContentVisual.ChartConfiguration.ContentUrl`. |
| <code><a href="#@cfq/cdk.CdkConstants.property.LINEAGE_VIEWER_URL_PLACEHOLDER">LINEAGE_VIEWER_URL_PLACEHOLDER</a></code> | <code>string</code> | Replaced by `StaticAssets.lineageViewerUrl`; the lineage payload follows it in the URL fragment. |
| <code><a href="#@cfq/cdk.CdkConstants.property.STATIC_PREFIX">STATIC_PREFIX</a></code> | <code>string</code> | Key prefix of the widget HTML and its vendored libraries. |

---

##### `DASHBOARD_SELF_URL_PLACEHOLDER`<sup>Required</sup> <a name="DASHBOARD_SELF_URL_PLACEHOLDER" id="@cfq/cdk.CdkConstants.property.DASHBOARD_SELF_URL_PLACEHOLDER"></a>

```typescript
public readonly DASHBOARD_SELF_URL_PLACEHOLDER: string;
```

- *Type:* string

Replaced by the dashboard's own console URL, for cross-sheet links in text boxes.

---

##### `DEFAULT_CONSOLE_URL_PATTERN`<sup>Required</sup> <a name="DEFAULT_CONSOLE_URL_PATTERN" id="@cfq/cdk.CdkConstants.property.DEFAULT_CONSOLE_URL_PATTERN"></a>

```typescript
public readonly DEFAULT_CONSOLE_URL_PATTERN: string;
```

- *Type:* string

Core's default console URL pattern (`${region}`, `${partition}`, `${account}`, `${id}`), re-exported with the same value.

---

##### `FORMULAS_BASE_URL_PLACEHOLDER`<sup>Required</sup> <a name="FORMULAS_BASE_URL_PLACEHOLDER" id="@cfq/cdk.CdkConstants.property.FORMULAS_BASE_URL_PLACEHOLDER"></a>

```typescript
public readonly FORMULAS_BASE_URL_PLACEHOLDER: string;
```

- *Type:* string

Replaced by `StaticAssets.formulasBaseUrl`, for a `ContentUrl` that names a formula file by absolute URL.

---

##### `FORMULAS_PREFIX`<sup>Required</sup> <a name="FORMULAS_PREFIX" id="@cfq/cdk.CdkConstants.property.FORMULAS_PREFIX"></a>

```typescript
public readonly FORMULAS_PREFIX: string;
```

- *Type:* string

Key prefix of the per-dashboard formula JSON files the KaTeX widget fetches.

---

##### `KATEX_WIDGET_URL_PLACEHOLDER`<sup>Required</sup> <a name="KATEX_WIDGET_URL_PLACEHOLDER" id="@cfq/cdk.CdkConstants.property.KATEX_WIDGET_URL_PLACEHOLDER"></a>

```typescript
public readonly KATEX_WIDGET_URL_PLACEHOLDER: string;
```

- *Type:* string

Replaced by `StaticAssets.widgetUrl`. Appears in `CustomContentVisual.ChartConfiguration.ContentUrl`.

---

##### `LINEAGE_VIEWER_URL_PLACEHOLDER`<sup>Required</sup> <a name="LINEAGE_VIEWER_URL_PLACEHOLDER" id="@cfq/cdk.CdkConstants.property.LINEAGE_VIEWER_URL_PLACEHOLDER"></a>

```typescript
public readonly LINEAGE_VIEWER_URL_PLACEHOLDER: string;
```

- *Type:* string

Replaced by `StaticAssets.lineageViewerUrl`; the lineage payload follows it in the URL fragment.

---

##### `STATIC_PREFIX`<sup>Required</sup> <a name="STATIC_PREFIX" id="@cfq/cdk.CdkConstants.property.STATIC_PREFIX"></a>

```typescript
public readonly STATIC_PREFIX: string;
```

- *Type:* string

Key prefix of the widget HTML and its vendored libraries.

The widget resolves `../formulas/` against it.

---

### Placeholders <a name="Placeholders" id="@cfq/cdk.Placeholders"></a>

Placeholder substitution over a dashboard's CloudFormation properties.

Statics on a class rather than
module-level functions: jsii exports only classes, interfaces and enums, so this is how the helpers
reach the Python, Java, .NET and Go targets (the module-private helpers above are not exported).


#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#@cfq/cdk.Placeholders.findRemaining">findRemaining</a></code> | `<json path>: <placeholder>` for every string anywhere in `properties` that still holds one of `names` (each written `${name}` or bare `name`; |
| <code><a href="#@cfq/cdk.Placeholders.substitute">substitute</a></code> | Return a copy of `properties` with every placeholder in `values` replaced inside string values under `ContentUrl` and `Content` keys, in one pass: a replacement is never scanned for further placeholders, so a value that spells another placeholder stays as that text. |

---

##### `findRemaining` <a name="findRemaining" id="@cfq/cdk.Placeholders.findRemaining"></a>

```typescript
import { Placeholders } from '@cfq/cdk'

Placeholders.findRemaining(properties: {[ key: string ]: any}, names: string[])
```

`<json path>: <placeholder>` for every string anywhere in `properties` that still holds one of `names` (each written `${name}` or bare `name`;

a bare name is looked for as `${name}`),
plus every `${name}` of the placeholder shape left inside a `ContentUrl` or `Content` value. Strings under
other keys are checked against `names` only, and a spelling that is not the placeholder shape (CloudFormation's
`${AWS::Region}`, a capitalized `${Region}` parameter reference) is never reported.

###### `properties`<sup>Required</sup> <a name="properties" id="@cfq/cdk.Placeholders.findRemaining.parameter.properties"></a>

- *Type:* {[ key: string ]: any}

---

###### `names`<sup>Required</sup> <a name="names" id="@cfq/cdk.Placeholders.findRemaining.parameter.names"></a>

- *Type:* string[]

---

##### `substitute` <a name="substitute" id="@cfq/cdk.Placeholders.substitute"></a>

```typescript
import { Placeholders } from '@cfq/cdk'

Placeholders.substitute(properties: {[ key: string ]: any}, values: {[ key: string ]: string})
```

Return a copy of `properties` with every placeholder in `values` replaced inside string values under `ContentUrl` and `Content` keys, in one pass: a replacement is never scanned for further placeholders, so a value that spells another placeholder stays as that text.

The four reserved names are
the one exception, and only inside the other values: a value may name them, and they are expanded once
there. Other strings (calculated-field expressions among them) are left as they are, so a QuickSight
parameter reference is never rewritten.

###### `properties`<sup>Required</sup> <a name="properties" id="@cfq/cdk.Placeholders.substitute.parameter.properties"></a>

- *Type:* {[ key: string ]: any}

---

###### `values`<sup>Required</sup> <a name="values" id="@cfq/cdk.Placeholders.substitute.parameter.values"></a>

- *Type:* {[ key: string ]: string}

---



### Version <a name="Version" id="@cfq/cdk.Version"></a>

Build metadata of the.




#### Constants <a name="Constants" id="Constants"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#@cfq/cdk.Version.property.PACKAGE_VERSION">PACKAGE_VERSION</a></code> | <code>string</code> | The version of. |

---

##### `PACKAGE_VERSION`<sup>Required</sup> <a name="PACKAGE_VERSION" id="@cfq/cdk.Version.property.PACKAGE_VERSION"></a>

```typescript
public readonly PACKAGE_VERSION: string;
```

- *Type:* string

The version of.

---


