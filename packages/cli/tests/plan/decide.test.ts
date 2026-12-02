// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ResourceType } from '@cfq/core';
import type { DescribeResult } from '../../src/aws/describe';
import { RESOURCE_OPS } from '../../src/aws/resourceOps';
import { decideSteps, failedStatusNote, unsentTagsNote } from '../../src/plan/decide';
import type { LatestVersion } from '../../src/plan/decide';

// Bodies are inlined into the steps; three distinguishable stand-ins are enough for the table.
const inputs = {
  create: { Body: 'create' },
  update: { Body: 'update' },
  permissions: { Body: 'perm' },
};
const noPerm = { ...inputs, permissions: null };
const absent: DescribeResult = { exists: false };
const present: DescribeResult = {
  exists: true,
  observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 2, errors: [] },
};

describe('decideSteps', () => {
  it.each([
    [ResourceType.DASHBOARD, 'create-dashboard', 'CREATION_SUCCESSFUL'],
    [ResourceType.ANALYSIS, 'create-analysis', 'CREATION_SUCCESSFUL'],
    [ResourceType.DATA_SOURCE, 'create-data-source', 'CREATION_SUCCESSFUL'],
    [ResourceType.THEME, 'create-theme', 'CREATION_SUCCESSFUL'],
    [ResourceType.DATA_SET, 'create-data-set', null],
    [ResourceType.TOPIC, 'create-topic', null],
    [ResourceType.FOLDER, 'create-folder', null],
    [ResourceType.REFRESH_SCHEDULE, 'create-refresh-schedule', null],
    [ResourceType.TOPIC_V2, 'create-topic-v2', null],
    [ResourceType.SPACE, 'create-space', null],
  ] as const)(
    '%s absent, no permissions input -> one %s step waiting for %s',
    (type, op, waitFor) => {
      expect(decideSteps(type, 'app/X', absent, noPerm)).toEqual([
        { constructPath: 'app/X', operation: op, input: inputs.create, waitFor },
      ]);
    },
  );

  it('absent dashboard with a permissions input -> create only (CreateDashboard carries Permissions)', () => {
    expect(
      decideSteps(ResourceType.DASHBOARD, 'app/Sales', absent, inputs).map((s) => s.operation),
    ).toEqual(['create-dashboard']);
  });

  it('absent topic with a permissions input -> create, then permissions (CreateTopic accepts none)', () => {
    expect(decideSteps(ResourceType.TOPIC, 'app/T', absent, inputs)).toEqual([
      { constructPath: 'app/T', operation: 'create-topic', input: inputs.create, waitFor: null },
      {
        constructPath: 'app/T',
        operation: 'update-topic-permissions',
        input: inputs.permissions,
        waitFor: null,
      },
    ]);
  });

  it('absent TopicV2 with a permissions input -> create, then permissions (CreateTopicV2 accepts none)', () => {
    expect(decideSteps(ResourceType.TOPIC_V2, 'app/T2', absent, inputs)).toEqual([
      {
        constructPath: 'app/T2',
        operation: 'create-topic-v2',
        input: inputs.create,
        waitFor: null,
      },
      {
        constructPath: 'app/T2',
        operation: 'update-topic-permissions-v2',
        input: inputs.permissions,
        waitFor: null,
      },
    ]);
  });

  it('absent Space with a permissions input -> create, then permissions (CreateSpace accepts none); existing -> update, then permissions', () => {
    expect(decideSteps(ResourceType.SPACE, 'app/Hub', absent, inputs)).toEqual([
      { constructPath: 'app/Hub', operation: 'create-space', input: inputs.create, waitFor: null },
      {
        constructPath: 'app/Hub',
        operation: 'update-space-permissions',
        input: inputs.permissions,
        waitFor: null,
      },
    ]);
    expect(decideSteps(ResourceType.SPACE, 'app/Hub', present, inputs)).toEqual([
      { constructPath: 'app/Hub', operation: 'update-space', input: inputs.update, waitFor: null },
      {
        constructPath: 'app/Hub',
        operation: 'update-space-permissions',
        input: inputs.permissions,
        waitFor: null,
      },
    ]);
  });

  it('a Space with a resources input -> create, resources, permissions; existing -> update, resources, permissions (the space is whole before its principals see it)', () => {
    const withResources = { ...inputs, resources: { Body: 'resources' } };
    const resourcesStep = {
      constructPath: 'app/Hub',
      operation: 'update-space-resources',
      input: withResources.resources,
      waitFor: null,
    };
    const permissionsStep = {
      constructPath: 'app/Hub',
      operation: 'update-space-permissions',
      input: inputs.permissions,
      waitFor: null,
    };
    expect(decideSteps(ResourceType.SPACE, 'app/Hub', absent, withResources)).toEqual([
      { constructPath: 'app/Hub', operation: 'create-space', input: inputs.create, waitFor: null },
      resourcesStep,
      permissionsStep,
    ]);
    expect(decideSteps(ResourceType.SPACE, 'app/Hub', present, withResources)).toEqual([
      { constructPath: 'app/Hub', operation: 'update-space', input: inputs.update, waitFor: null },
      resourcesStep,
      permissionsStep,
    ]);
    // Without permissions the resources step is the last one.
    expect(
      decideSteps(ResourceType.SPACE, 'app/Hub', absent, { ...withResources, permissions: null }),
    ).toEqual([
      { constructPath: 'app/Hub', operation: 'create-space', input: inputs.create, waitFor: null },
      resourcesStep,
    ]);
  });

  it('a Space has no resources step when the input is null or absent, and no other type gets one however the input is set', () => {
    // A converged space: the caller left out everything the space holds, so nothing is left to add.
    for (const none of [null, undefined]) {
      expect(
        decideSteps(ResourceType.SPACE, 'app/Hub', present, { ...inputs, resources: none }).map(
          (s) => s.operation,
        ),
      ).toEqual(['update-space', 'update-space-permissions']);
    }
    const withResources = { ...inputs, resources: { Body: 'resources' } };
    expect(
      decideSteps(ResourceType.TOPIC_V2, 'app/T2', absent, withResources).map((s) => s.operation),
    ).toEqual(['create-topic-v2', 'update-topic-permissions-v2']);
    expect(
      decideSteps(ResourceType.FOLDER, 'app/F', present, withResources).map((s) => s.operation),
    ).toEqual(['update-folder', 'update-folder-permissions']);
  });

  it('says which tags the plan does not send, by key, and says nothing when there are none', () => {
    expect(unsentTagsNote([])).toBeUndefined();
    expect(unsentTagsNote(['team', 'stage'])).toBe(
      'cfq apply will not send the tags (team, stage): CreateSpace and UpdateSpace take none and TagResource lists no space, so only the template writes them',
    );
  });

  // The service assigns a flow its FlowId, so cfq could not tell an existing flow from a new one: a flow has no step in any plan.
  it.each([
    ['absent', absent],
    ['existing', present],
  ])(
    'refuses a flow that is %s, by its type and by its construct path, and plans no step',
    (_what, describeResult) => {
      for (const given of [inputs, noPerm]) {
        expect(() => decideSteps(ResourceType.FLOW, 'app/F', describeResult, given)).toThrow(
          /^app\/F: Flow is not planned or applied by cfq: the service assigns a flow its FlowId when CreateFlow answers/,
        );
      }
    },
  );

  it('refuses exactly the types whose row says they are not plannable, and plans every other type', () => {
    const types = Object.keys(RESOURCE_OPS) as ResourceType[];
    const refused = types.filter((type) => {
      try {
        decideSteps(type, 'app/X', absent, noPerm);
        return false;
      } catch {
        return true;
      }
    });
    // The table is read, not assumed: the types it holds include ones that plan, and the refused ones are the unplannable rows.
    expect(types).toContain(ResourceType.DASHBOARD);
    expect(refused).toEqual(types.filter((type) => !RESOURCE_OPS[type].plannable));
    expect(refused).toEqual([ResourceType.FLOW]);
  });

  it('existing dashboard -> update, publish, permissions', () => {
    expect(decideSteps(ResourceType.DASHBOARD, 'app/Sales', present, inputs)).toEqual([
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard',
        input: inputs.update,
        waitFor: 'UPDATE_SUCCESSFUL',
      },
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard-published-version',
        input: null,
        waitFor: null,
      },
      {
        constructPath: 'app/Sales',
        operation: 'update-dashboard-permissions',
        input: inputs.permissions,
        waitFor: null,
      },
    ]);
  });

  it('existing dashboard without permissions -> update, publish', () => {
    expect(
      decideSteps(ResourceType.DASHBOARD, 'app/Sales', present, noPerm).map((s) => s.operation),
    ).toEqual(['update-dashboard', 'update-dashboard-published-version']);
  });

  it('existing dataset -> update (no wait) then permissions', () => {
    expect(decideSteps(ResourceType.DATA_SET, 'app/Orders', present, inputs)).toEqual([
      {
        constructPath: 'app/Orders',
        operation: 'update-data-set',
        input: inputs.update,
        waitFor: null,
      },
      {
        constructPath: 'app/Orders',
        operation: 'update-data-set-permissions',
        input: inputs.permissions,
        waitFor: null,
      },
    ]);
  });

  it('existing analysis -> update waiting for UPDATE_SUCCESSFUL', () => {
    expect(decideSteps(ResourceType.ANALYSIS, 'app/A', present, noPerm)).toEqual([
      {
        constructPath: 'app/A',
        operation: 'update-analysis',
        input: inputs.update,
        waitFor: 'UPDATE_SUCCESSFUL',
      },
    ]);
  });

  it('existing refresh schedule never gets a permissions step', () => {
    expect(
      decideSteps(ResourceType.REFRESH_SCHEDULE, 'app/R', present, inputs).map((s) => s.operation),
    ).toEqual(['update-refresh-schedule']);
  });

  it('refuses when the existing resource is mid-change or deleted', () => {
    const busy: DescribeResult = {
      exists: true,
      observed: { status: 'UPDATE_IN_PROGRESS', errors: [] },
    };
    expect(() => decideSteps(ResourceType.DASHBOARD, 'app/Sales', busy, inputs)).toThrow(
      /app\/Sales: resource is UPDATE_IN_PROGRESS; plan again when it settles/,
    );
    const gone: DescribeResult = { exists: true, observed: { status: 'DELETED', errors: [] } };
    expect(() => decideSteps(ResourceType.DASHBOARD, 'app/Sales', gone, inputs)).toThrow(
      /app\/Sales: resource is DELETED/,
    );
  });

  describe('the newest version of a versioned resource', () => {
    // Version 3 is the published one and is settled; the newest version is a later one.
    it.each([
      [ResourceType.DASHBOARD, 'dashboard', 'UPDATE_IN_PROGRESS'],
      [ResourceType.DASHBOARD, 'dashboard', 'CREATION_IN_PROGRESS'],
      [ResourceType.THEME, 'theme', 'UPDATE_IN_PROGRESS'],
      [ResourceType.THEME, 'theme', 'CREATION_IN_PROGRESS'],
    ] as const)(
      'refuses a %s whose newest version (%s) is %s although the published one is settled, naming the resource, the version and the status',
      (type, label, status) => {
        const latest: LatestVersion = { versionNumber: 4, status };
        expect(() => decideSteps(type, 'app/X', present, inputs, latest)).toThrow(
          new RegExp(`app/X: ${label} version 4 is ${status}; plan again when it settles`),
        );
      },
    );

    it('plans an update over a newest version that has settled, with the published read left for the publish step', () => {
      const latest: LatestVersion = { versionNumber: 4, status: 'UPDATE_SUCCESSFUL' };
      expect(
        decideSteps(ResourceType.DASHBOARD, 'app/Sales', present, inputs, latest).map(
          (s) => s.operation,
        ),
      ).toEqual([
        'update-dashboard',
        'update-dashboard-published-version',
        'update-dashboard-permissions',
      ]);
    });

    it('plans an update over a newest version that failed, as the same update-<type> step', () => {
      const latest: LatestVersion = { versionNumber: 4, status: 'UPDATE_FAILED' };
      expect(
        decideSteps(ResourceType.THEME, 'app/Look', present, inputs, latest).map(
          (s) => s.operation,
        ),
      ).toEqual(['update-theme', 'update-theme-permissions']);
    });
  });
});

describe('failedStatusNote', () => {
  const settled: DescribeResult = {
    exists: true,
    observed: { status: 'CREATION_SUCCESSFUL', versionNumber: 3, errors: [] },
  };

  it.each(['CREATION_FAILED', 'UPDATE_FAILED'] as const)(
    'names a newest version in %s with its number',
    (status) => {
      const note = failedStatusNote(ResourceType.DASHBOARD, settled, {
        versionNumber: 4,
        status,
      });
      expect(note).toContain('dashboard version 4');
      expect(note).toContain(status);
    },
  );

  it('names a failed status of a resource that has no versions', () => {
    const failed: DescribeResult = {
      exists: true,
      observed: { status: 'CREATION_FAILED', errors: [] },
    };
    const note = failedStatusNote(ResourceType.ANALYSIS, failed);
    expect(note).toContain('analysis');
    expect(note).toContain('CREATION_FAILED');
  });

  it('has nothing to say about a settled resource, a status-less one or an absent one', () => {
    expect(failedStatusNote(ResourceType.DASHBOARD, settled)).toBeUndefined();
    expect(
      failedStatusNote(ResourceType.DASHBOARD, settled, {
        versionNumber: 4,
        status: 'UPDATE_SUCCESSFUL',
      }),
    ).toBeUndefined();
    expect(
      failedStatusNote(ResourceType.DATA_SET, {
        exists: true,
        observed: { status: null, errors: [] },
      }),
    ).toBeUndefined();
    expect(failedStatusNote(ResourceType.DASHBOARD, { exists: false })).toBeUndefined();
  });

  it('reads the newest version before the published one: a settled newest version hides an older failure', () => {
    const failedPublished: DescribeResult = {
      exists: true,
      observed: { status: 'CREATION_FAILED', versionNumber: 2, errors: [] },
    };
    expect(
      failedStatusNote(ResourceType.DASHBOARD, failedPublished, {
        versionNumber: 3,
        status: 'UPDATE_SUCCESSFUL',
      }),
    ).toBeUndefined();
  });
});
