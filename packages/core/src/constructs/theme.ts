// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import type { ThemeConfiguration } from '../generated';
import { charLength, CliOperation, QuickSightResource, ResourceType } from './resource';
import type { QuickSightResourceProps } from './resource';
import { applyApiShape, toApiJson } from './serialize';

export interface ThemeProps extends QuickSightResourceProps {
  /** Display name, 1 to 2048 characters. */
  readonly name: string;
  /**
   * The id of a starting theme the service lists (`ListThemes`; for example `MIDNIGHT`, `CLASSIC`, `SEASIDE`, `RAINIER`).
   * Default `MIDNIGHT`. The CreateTheme page says "All themes inherit from one of the starting themes defined by Amazon Quick
   * Sight. For a list of the starting themes, use `ListThemes` or choose **Themes** from within an analysis"
   * (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTheme.html), so no set is validated here and a custom
   * theme's own id is a legal base.
   */
  readonly baseThemeId?: string;
  /** Default: an empty configuration, which the API accepts and which inherits everything from the base theme. */
  readonly configuration?: ThemeConfiguration;
  /** A description of this version of the theme, 1 to 512 characters: the API bounds it, so an empty string or a longer one is refused. */
  readonly versionDescription?: string;
}

export class Theme extends QuickSightResource {
  public readonly name: string;
  public readonly baseThemeId: string;
  private readonly props: ThemeProps;

  constructor(scope: Construct, id: string, props: ThemeProps) {
    super(scope, id, ResourceType.THEME, props);
    // A refusal takes the node out of the tree (`_refuse`), so a caught construction error leaves nothing behind.
    if (typeof props.name !== 'string' || props.name.length < 1 || charLength(props.name) > 2048) {
      this._refuse(new Error(`${this.node.path}: name must be 1 to 2048 characters`));
    }
    // Only `undefined` is absent: a `null` or a non-string is refused by name, where a length read on it would throw a TypeError
    // past the undo. The bounds are the CreateTheme page's (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_CreateTheme.html):
    // BaseThemeId is 1 to 512 characters of `[\w\-]`, VersionDescription is 1 to 512 characters (checked below by the base's
    // helper). The API minimum of 1 is why an empty string is refused rather than left out.
    const base = props.baseThemeId as unknown;
    if (base !== undefined) {
      if (typeof base !== 'string') {
        this._refuse(new Error(`${this.node.path}: baseThemeId must be a string`));
      } else if (base.length === 0) {
        this._refuse(new Error(`${this.node.path}: baseThemeId must not be empty`));
      } else if (base.length > 512 || !/^[\w-]+$/.test(base)) {
        this._refuse(
          new Error(
            `${this.node.path}: baseThemeId must be 1 to 512 characters of letters, digits, underscores and dashes`,
          ),
        );
      }
    }
    this._refuseOptionalString('versionDescription', props.versionDescription, 512, 'description');
    this.name = props.name;
    this.baseThemeId = props.baseThemeId ?? 'MIDNIGHT';
    // A copy taken here, so a caller who changes its props object (or the configuration it holds) afterwards changes nothing
    // this theme renders.
    this.props = {
      ...props,
      configuration: this._snapshot('configuration', props.configuration) as
        ThemeConfiguration | undefined,
    };
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(); this class has no edges, and the every-class
    // test reads the call.
    this._assertSameAppOrRefuse();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return {
      Name: this.name,
      BaseThemeId: this.baseThemeId,
      Configuration: toApiJson(this.props.configuration ?? {}),
    };
  }

  protected arnKind(): string {
    return 'theme';
  }

  protected idFieldName(): string {
    return 'ThemeId';
  }

  // No edge member, so no referencedResources() override: the base's [] is this class's list.

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(operation: CliOperation): { [key: string]: any } {
    // CreateTheme and UpdateTheme take the same members (the update has no Permissions or Tags, which the base adds for a create
    // only). The API-side pass is the identity today and picks up a future ThemeResource row of the generated tables with no
    // change here; CloudFormation spells the same members unshaped.
    void operation;
    return applyApiShape(this.body(), 'Theme');
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return this.body();
  }

  private body(): { [key: string]: unknown } {
    const body: { [key: string]: unknown } = this.toDefinition();
    if (this.props.versionDescription !== undefined) {
      body.VersionDescription = this.props.versionDescription;
    }
    return body;
  }
}
