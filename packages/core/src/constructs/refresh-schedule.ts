// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import type { Construct } from 'constructs';
import { DayOfWeek, Interval, RefreshType } from '../generated';
import type { RefreshOnDay } from '../generated';
import type { DataSet } from './data-set';
import { CliOperation, QuickSightResource, ResourceType } from './resource';
import type { CfnResource, QuickSightResourceProps } from './resource';
import { toApiBody, toApiJson } from './serialize';

export interface RefreshScheduleProps extends QuickSightResourceProps {
  /**
   * Exactly one of `dataSet` and `dataSetId`. `dataSet:` binds the dataset: a `dependsOn` edge, and the request's DataSetId is
   * derived from it. A BARE `dataSetId` adds no edge and is exposed as the construct's public `dataSetId` member; synth's
   * in-app-arn pass reads that member and nothing else, and refuses one equal to the resourceId of a DataSet of the same app
   * with `InAppDataSetArnError` (`<constructPath> dataSetId: use \`dataSet:\` for an in-app DataSet`), because CreateRefreshSchedule
   * fails when the plan creates the schedule before its dataset. A bare id has no account or region, so the id alone is matched.
   */
  readonly dataSet?: DataSet;
  readonly dataSetId?: string;
  /** `FULL_REFRESH` or `INCREMENTAL_REFRESH`. */
  readonly refreshType: string;
  /**
   * `MINUTE15 | MINUTE30 | HOURLY | DAILY | WEEKLY | MONTHLY`. The RefreshFrequency page says MINUTE15 and MINUTE30 are supported
   * for incremental refreshes only, and that `refreshOnDay` is required for WEEKLY and MONTHLY; both are checked.
   */
  readonly interval: string;
  /** `HH:MM`, 1 to 128 characters; not needed for HOURLY and finer. The shape is the service's to judge. */
  readonly timeOfTheDay?: string;
  /** A Java time zone id, 1 to 128 characters. Default `UTC` (the pages state no default; it is written explicitly). */
  readonly timezone?: string;
  /**
   * Required for WEEKLY (give `dayOfWeek`) and MONTHLY. Give one member, never both. `dayOfMonth` is `LAST_DAY_OF_MONTH` or 1 to 28
   * (the ScheduleRefreshOnEntity page). Which member a MONTHLY schedule takes is not checked: the API page and the CloudFormation
   * page differ, so the service decides.
   */
  readonly refreshOnDay?: RefreshOnDay;
  /**
   * `YYYY-MM-DDTHH:MM:SS`, 1 to 128 characters, written as given. The API types the member as a Timestamp and CloudFormation as
   * a string; how a timestamp without a zone is read is the service's.
   */
  readonly startAfterDateTime?: string;
}

// The ScheduleRefreshOnEntity page's DayOfMonth pattern (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_ScheduleRefreshOnEntity.html).
const DAY_OF_MONTH = /^(?:LAST_DAY_OF_MONTH|1[0-9]|2[0-8]|[12]|[3-9])$/;

/**
 * The construct id (or `resourceId`) is the ScheduleId. The request's id field is the dataset's, because the schedule lives
 * under the dataset in the API: the base class writes `[idFieldName()]: resourceId`, which here would be the schedule id, so
 * the two renderings below overwrite `DataSetId` with the id of the dataset the schedule REFRESHES (the bound DataSet's
 * resourceId, else the bare dataSetId as given) and keep `ScheduleId` as this resource's own.
 */
export class RefreshSchedule extends QuickSightResource {
  public static readonly REFRESH_TYPES: string[] = Object.freeze(
    Object.values(RefreshType),
  ) as string[];
  public static readonly INTERVALS: string[] = Object.freeze(Object.values(Interval)) as string[];

  /**
   * `props.dataSetId` as given: set ONLY when the schedule was constructed with the bare id, undefined for one bound through
   * `dataSet:`. A public jsii-visible optional readonly member, so synth's in-app-arn pass (and a consumer in any target) reads
   * it and nothing else to tell a bare schedule from a bound one.
   */
  public readonly dataSetId?: string;
  /** The dataset the request names under `DataSetId`: the bound construct's resourceId, or the bare id. */
  private readonly targetDataSetId: string;
  private readonly boundDataSet: DataSet | undefined;
  /** The values the constructor checked, rendered from, so a props object changed afterwards changes nothing. */
  private readonly checked: {
    readonly refreshType: string;
    readonly interval: string;
    readonly timeOfTheDay: string | undefined;
    readonly timeZone: string;
    readonly refreshOnDay: RefreshOnDay | undefined;
    readonly startAfterDateTime: string | undefined;
  };

  constructor(scope: Construct, id: string, props: RefreshScheduleProps) {
    super(scope, id, ResourceType.REFRESH_SCHEDULE, props);
    // Every refusal goes through `_refuse`, so a refused construction leaves no node in the tree. Only `undefined` is absent: a
    // `null` or a value of another type is refused by name.
    const p = this.node.path;
    if ((props.permissions?.length ?? 0) > 0 || Object.keys(props.tags ?? {}).length > 0) {
      this._refuse(new Error(`${p}: a refresh schedule has no permissions or tags`));
    }
    // The ScheduleId bound is the CloudFormation RefreshScheduleMap page's (1 to 128 characters); the API page states none, and
    // the generated template validator enforces it.
    if (this.resourceId.length > 128) {
      this._refuse(new Error(`${p}: resourceId (the ScheduleId) must be 1 to 128 characters`));
    }
    const dataSet = props.dataSet as unknown;
    if (
      dataSet !== undefined &&
      (!QuickSightResource.isQuickSightResource(dataSet) ||
        (dataSet as QuickSightResource).resourceType !== ResourceType.DATA_SET)
    ) {
      this._refuse(
        new Error(`${p}: dataSet must be a DataSet construct; give dataSet: or dataSetId:`),
      );
    }
    const dataSetId = props.dataSetId as unknown;
    if (dataSetId !== undefined && (typeof dataSetId !== 'string' || dataSetId.length === 0)) {
      this._refuse(
        new Error(`${p}: dataSetId must be a non-empty string; give an id or use dataSet:`),
      );
    }
    if ((dataSet === undefined) === (dataSetId === undefined)) {
      this._refuse(new Error(`${p}: exactly one of dataSet or dataSetId is required`));
    }
    if (props.dataSet && props.dataSet.importMode === 'DIRECT_QUERY') {
      this._refuse(
        new Error(
          `${p}: dataset ${props.dataSet.node.path} is DIRECT_QUERY; there is no ingestion to schedule`,
        ),
      );
    }
    const refreshType = props.refreshType as unknown;
    if (typeof refreshType !== 'string' || !RefreshSchedule.REFRESH_TYPES.includes(refreshType)) {
      this._refuse(
        new Error(
          `${p}: refreshType must be ${RefreshSchedule.REFRESH_TYPES.join(' or ')}, got "${String(refreshType)}"`,
        ),
      );
    }
    const interval = props.interval as unknown;
    if (typeof interval !== 'string' || !RefreshSchedule.INTERVALS.includes(interval)) {
      this._refuse(
        new Error(
          `${p}: interval must be one of ${RefreshSchedule.INTERVALS.join(', ')}, got "${String(interval)}"`,
        ),
      );
    }
    // The bounds are the CloudFormation ScheduleFrequency and RefreshScheduleMap pages' (1 to 128 characters,
    // https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-properties-quicksight-refreshschedule-schedulefrequency.html);
    // the API pages state none, and the generated template validator enforces them.
    this._refuseOptionalString('timeOfTheDay', props.timeOfTheDay, 128);
    this._refuseOptionalString('timezone', props.timezone, 128);
    this._refuseOptionalString('startAfterDateTime', props.startAfterDateTime, 128);
    const onDay = props.refreshOnDay as unknown;
    let dayOfWeek: unknown;
    let dayOfMonth: unknown;
    if (onDay !== undefined) {
      if (onDay === null || typeof onDay !== 'object' || Array.isArray(onDay)) {
        this._refuse(new Error(`${p}: refreshOnDay must be an object`));
      }
      // Only the two members the generated struct has are accepted: any other key (a misspelling, or the PascalCase spelling
      // of a member beside its camelCase one) would be copied into the request unchecked and fail at render.
      for (const key of Object.keys(onDay as object)) {
        if (key !== 'dayOfWeek' && key !== 'dayOfMonth') {
          this._refuse(
            new Error(
              `${p}: refreshOnDay has an unknown key "${key}"; give dayOfWeek or dayOfMonth`,
            ),
          );
        }
      }
      ({ dayOfWeek, dayOfMonth } = onDay as { dayOfWeek?: unknown; dayOfMonth?: unknown });
      // A known key whose value is undefined counts as absent.
      if (dayOfWeek === undefined && dayOfMonth === undefined) {
        this._refuse(new Error(`${p}: refreshOnDay needs dayOfWeek or dayOfMonth`));
      }
      if (dayOfWeek !== undefined && dayOfMonth !== undefined) {
        this._refuse(
          new Error(
            `${p}: refreshOnDay has both dayOfWeek and dayOfMonth; give one of dayOfWeek or dayOfMonth`,
          ),
        );
      }
      if (
        dayOfWeek !== undefined &&
        (typeof dayOfWeek !== 'string' ||
          !(Object.values(DayOfWeek) as string[]).includes(dayOfWeek))
      ) {
        this._refuse(
          new Error(
            `${p}: refreshOnDay.dayOfWeek must be one of ${Object.values(DayOfWeek).join(', ')}, got "${String(dayOfWeek)}"`,
          ),
        );
      }
      // The ScheduleRefreshOnEntity page's pattern is the stricter of the two sources (the CloudFormation page says any string of
      // 1 to 128 characters), and the service enforces it.
      if (
        dayOfMonth !== undefined &&
        (typeof dayOfMonth !== 'string' || !DAY_OF_MONTH.test(dayOfMonth))
      ) {
        this._refuse(
          new Error(
            `${p}: refreshOnDay.dayOfMonth must be LAST_DAY_OF_MONTH or a day from 1 to 28, got "${String(dayOfMonth)}"`,
          ),
        );
      }
    }
    // The RefreshFrequency page (https://docs.aws.amazon.com/quicksight/latest/APIReference/API_RefreshFrequency.html) says
    // refreshOnDay is required for weekly and monthly intervals, and that MINUTE15 and MINUTE30 are supported for incremental
    // refreshes only. A WEEKLY schedule needs the day of the week. Which member a MONTHLY schedule takes is not checked: the API
    // page does not say, the CloudFormation page lists the day of the month, and the service decides, so either member is
    // admitted (which page wins is for a read of the service model, not for this check).
    if ((interval === 'WEEKLY' || interval === 'MONTHLY') && onDay === undefined) {
      this._refuse(new Error(`${p}: interval ${interval} requires refreshOnDay`));
    }
    if (interval === 'WEEKLY' && dayOfWeek === undefined) {
      this._refuse(new Error(`${p}: interval WEEKLY requires refreshOnDay.dayOfWeek`));
    }
    if (
      (interval === 'MINUTE15' || interval === 'MINUTE30') &&
      refreshType !== RefreshType.INCREMENTAL_REFRESH
    ) {
      this._refuse(
        new Error(`${p}: interval ${interval} is supported for INCREMENTAL_REFRESH only`),
      );
    }
    this.dataSetId = props.dataSetId;
    this.boundDataSet = props.dataSet;
    this.targetDataSetId = props.dataSet ? props.dataSet.resourceId : (props.dataSetId as string);
    this.checked = {
      refreshType: refreshType as string,
      interval: interval as string,
      timeOfTheDay: props.timeOfTheDay,
      timeZone: props.timezone ?? 'UTC',
      // Built from the two checked members only, so nothing unchecked reaches the request.
      refreshOnDay:
        onDay === undefined
          ? undefined
          : ({
              ...(dayOfWeek !== undefined ? { dayOfWeek } : {}),
              ...(dayOfMonth !== undefined ? { dayOfMonth } : {}),
            } as RefreshOnDay),
      startAfterDateTime: props.startAfterDateTime,
    };
    // Every concrete constructor ends with the base's _assertSameAppOrRefuse(), which judges referencedResources() (this class's
    // override, read from the field just set), so a dataSet of another QuickSightApp is refused here with the base's one
    // foreign-app text.
    this._assertSameAppOrRefuse();
  }

  /**
   * A refresh schedule's ARN is assigned by the service and no public page gives its shape, so this throws rather than build one
   * a permission or a membership would use silently and the service would refuse at apply.
   */
  public get arn(): string {
    throw new Error(
      `${this.node.path}: a refresh schedule ARN is assigned by the service and cannot be derived from the schedule id "${this.resourceId}"`,
    );
  }

  /**
   * The one override of the base's own-id write: the base writes the resource's own `resourceId` into the body's id
   * member, which here is `DataSetId` and would carry the SCHEDULE id; the request names the dataset it REFRESHES, so
   * `DataSetId` is the bound DataSet's resourceId (through `dataSet:`) or the bare `dataSetId` as given, and `ScheduleId` inside
   * `Schedule` is this resource's own `resourceId`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toCliInput(operation: CliOperation): { [key: string]: any } {
    return { ...super.toCliInput(operation), DataSetId: this.targetDataSetId };
  }

  /** The same override for the template: `DataSetId` is the target dataset's id, `Schedule.ScheduleId` this schedule's. */
  public toCloudFormation(): CfnResource {
    const cfn = super.toCloudFormation();
    return {
      cfnType: cfn.cfnType,
      properties: { ...cfn.properties, DataSetId: this.targetDataSetId },
    };
  }

  /** `{ Schedule: {...} }` in the API spelling: `Timezone`, from the generated tables through `toApiBody`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  public toDefinition(): { [key: string]: any } {
    return toApiBody('RefreshSchedule', this.model());
  }

  /** The ARN segment for this resource type; never read, because `arn` throws: no public page gives a refresh schedule's ARN shape. */
  protected arnKind(): string {
    return 'dataset';
  }

  protected idFieldName(): string {
    return 'DataSetId';
  }

  /** @internal CreateRefreshSchedule takes no Permissions (the API page lists none). */
  protected _acceptsInlinePermissions(): boolean {
    return false;
  }

  /** @internal CreateRefreshSchedule takes no Tags (the API page lists none). */
  protected _acceptsTags(): boolean {
    return false;
  }

  /**
   * @internal A schedule has no permissions request. The base already returns no grants for no permissions; this is kept so a
   * subclass that bypasses the constructor check still renders none.
   */
  protected _permissionsGrantFields(): { [key: string]: unknown } {
    return {};
  }

  /** The base's edges plus the bound dataSet, if any (a bare dataSetId adds none), read from the field the constructor set. */
  protected referencedResources(): QuickSightResource[] {
    return [...super.referencedResources(), ...(this.boundDataSet ? [this.boundDataSet] : [])];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected requestBody(_operation: CliOperation): { [key: string]: any } {
    // CreateRefreshSchedule and UpdateRefreshSchedule take the same `Schedule`.
    return toApiBody('RefreshSchedule', this.model());
  }

  /** The same model in the CloudFormation spelling, which writes the time zone `TimeZone` (the generated member name, unshaped). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jsii map of any
  protected cfnProperties(): { [key: string]: any } {
    return toApiJson(this.model()) as { [key: string]: unknown };
  }

  /**
   * The camelCase model of the `RefreshScheduleMap` struct. The key is `timeZone`, the generated member name, which the two
   * tables respell (`TimeZone` for CloudFormation, `Timezone` for the API): `timezone` is also a name in `MEMBER_NAMES` (for
   * AssetOptions) and would write `Timezone` into both files with no respell and no error.
   */
  private model(): { [key: string]: unknown } {
    return {
      schedule: {
        scheduleId: this.resourceId,
        refreshType: this.checked.refreshType,
        scheduleFrequency: {
          interval: this.checked.interval,
          refreshOnDay: this.checked.refreshOnDay,
          timeOfTheDay: this.checked.timeOfTheDay,
          timeZone: this.checked.timeZone,
        },
        startAfterDateTime: this.checked.startAfterDateTime,
      },
    };
  }
}
