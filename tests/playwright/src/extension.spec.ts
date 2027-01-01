/**********************************************************************
 * Copyright (C) 2025 - 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

import type { ExtensionsPage } from '@podman-desktop/tests-playwright';
import {
  expect as playExpect,
  test,
  RunnerOptions,
  PreferencesPage,
  KubernetesResourceState,
} from '@podman-desktop/tests-playwright';
import { KubernetesDashboardDetailsPage } from './model/pages/kd-details-page';
import { handleWebview } from './utils/webviewHandler';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';
import { KubernetesBar } from './model/pages/navigation';
import { KubernetesResources } from './model/core/types';
import { createKubernetesResource, expectKubernetesContext } from '/@/utility/kubernetes';
import { anonymousUserTests } from './anonymous-user';
import { podLogsTests } from './pod-logs';
import { dashboardApiTests } from './dashboard-api';
import { uiStatusErrorsTests } from './ui-status-errors';
import { getProxyWatchMetrics } from './utils/proxy-watch-metrics';

const EXTENSION_OCI_IMAGE =
  process.env.EXTENSION_OCI_IMAGE ?? 'ghcr.io/podman-desktop/podman-desktop-extension-kubernetes-dashboard:latest';
const EXTENSION_PREINSTALLED: boolean = process.env.EXTENSION_PREINSTALLED === 'true';
const CATALOG_EXTENSION_LABEL: string = 'podman-desktop.kubernetes-dashboard';
const CATALOG_EXTENSION_NAME: string = 'Kubernetes Dashboard';
const CATALOG_STATUS_ACTIVE: string = 'ACTIVE';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test.use({
  runnerOptions: new RunnerOptions({
    customFolder: 'kubernetes-dashboard-tests',
    /**
     * For performance reasons, disable extensions which are not necessary for the e2e
     */
    customSettings: {
      'extensions.disabled': [
        'podman-desktop.compose',
        'podman-desktop.docker',
        'podman-desktop.kind',
        'podman-desktop.kubectl-cli',
        'podman-desktop.lima',
        'podman-desktop.minikube',
        'podman-desktop.registries',
      ],
    },
  }),
});

test.beforeAll(async ({ runner, welcomePage }) => {
  test.setTimeout(80_000);

  runner.setVideoAndTraceName('kubernetes-dashboard-e2e');
  await welcomePage.handleWelcomePage(true);
});

test.afterAll(async ({ runner }) => {
  test.setTimeout(200_000);
  await runner.close();
});

test.describe(`Extension installation and verification`, { tag: ['@integration', '@anonymous'] }, () => {
  test.skip(EXTENSION_PREINSTALLED, 'Extension is preinstalled');
  test.describe.serial(`Extension installation`, () => {
    let extensionsPage: ExtensionsPage;

    test(`Open Settings -> Extensions page`, async ({ navigationBar }) => {
      const dashboardPage = await navigationBar.openDashboard();
      await playExpect(dashboardPage.mainPage).toBeVisible();
      extensionsPage = await navigationBar.openExtensions();
      await playExpect(extensionsPage.header).toBeVisible();
    });

    test(`Install extension`, async () => {
      await extensionsPage.installExtensionFromOCIImage(EXTENSION_OCI_IMAGE);
    });

    test('Extension (card) is installed, present and active', async ({ navigationBar }) => {
      const extensions = await navigationBar.openExtensions();
      await playExpect
        .poll(async () => await extensions.extensionIsInstalled(CATALOG_EXTENSION_LABEL), {
          timeout: 30000,
        })
        .toBeTruthy();
      const extensionCard = await extensions.getInstalledExtension(CATALOG_EXTENSION_NAME, CATALOG_EXTENSION_LABEL);
      await playExpect(extensionCard.status).toHaveText(CATALOG_STATUS_ACTIVE);
    });

    test(`Extension's details show correct status, no error`, async ({ page, navigationBar }) => {
      const extensions = await navigationBar.openExtensions();
      const extensionCard = await extensions.getInstalledExtension('kubernetes-dashboard', CATALOG_EXTENSION_LABEL);
      await extensionCard.openExtensionDetails(CATALOG_EXTENSION_NAME);
      const details = new KubernetesDashboardDetailsPage(page);
      await playExpect(details.heading).toBeVisible();
      await playExpect(details.status).toHaveText(CATALOG_STATUS_ACTIVE);
      const errorTab = details.tabs.getByRole('button', { name: 'Error' });
      // we would like to propagate the error's stack trace into test failure message
      let stackTrace = '';
      if ((await errorTab.count()) > 0) {
        await details.activateTab('Error');
        stackTrace = await details.errorStackTrace.innerText();
      }
      await playExpect(errorTab, `Error Tab was present with stackTrace: ${stackTrace}`).not.toBeVisible();
    });
  });
});

test.describe(`Configure kubeconfig file`, { tag: ['@integration', '@anonymous'] }, () => {
  test('Load kubeconfig file in Preferences', async ({ page, navigationBar }) => {
    // copy testing kubeconfig file to the expected location
    const kubeConfigPathSrc = path.resolve(__dirname, '..', '..', 'resources', 'envtest-kubeconfig');
    const kubeConfigPathDst = path.resolve(__dirname, '..', 'tests', 'playwright', 'resources', 'kube-config');
    fs.mkdirSync(path.dirname(kubeConfigPathDst), { recursive: true });
    fs.copyFileSync(kubeConfigPathSrc, kubeConfigPathDst);

    // open preferences page
    const settingsBar = await navigationBar.openSettings();
    await settingsBar.expandPreferencesTab();
    const preferencesPage = await settingsBar.openTabPage(PreferencesPage);
    await playExpect(preferencesPage.heading).toBeVisible();

    await preferencesPage.selectKubeFile(kubeConfigPathDst);

    await expectKubernetesContext(page, 'envtest');
  });
});

test.describe(`Extension usage`, { tag: '@integration' }, () => {
  let navigation: KubernetesBar;

  test('Open Extension webview and verify the dashboard is connected', async ({ runner, page, navigationBar }) => {
    // open the webview
    const [, webview] = await handleWebview(runner, page, navigationBar);

    navigation = new KubernetesBar(webview);
    await playExpect(navigation.title).toBeVisible();

    const dashboardPage = await navigation.openKubernetesDashboardPage();
    const status = await dashboardPage.getStatus();
    playExpect(status).toContain('Connected');
  });

  test('eager watches stay open while lazy watches expire after leaving their page', async () => {
    const proxyUrl = process.env.E2E_MITMPROXY_URL;
    if (!proxyUrl) {
      test.skip(true, 'Watch metrics are available only in the mitmproxy job');
      return;
    }
    test.setTimeout(90_000);

    const eagerPaths = [
      '/api/v1/nodes',
      '/api/v1/namespaces',
      '/api/v1/namespaces/default/pods',
      '/apis/apps/v1/namespaces/default/deployments',
    ];
    const leasesPath = '/apis/coordination.k8s.io/v1/namespaces/default/leases';
    const roleBindingsPath = '/apis/rbac.authorization.k8s.io/v1/namespaces/default/rolebindings';
    const lazyPaths = [leasesPath, roleBindingsPath];
    const activeCounts = async (paths: string[]): Promise<number[]> => {
      const metrics = await getProxyWatchMetrics(proxyUrl);
      return paths.map(path => metrics.active_by_path[path] ?? 0);
    };

    await playExpect.poll(() => activeCounts(eagerPaths), { timeout: 15_000 }).toEqual([1, 1, 1, 1]);
    playExpect(await activeCounts(lazyPaths)).toEqual([0, 0]);

    const leasesPage = await navigation.openTabPage(KubernetesResources.Leases);
    await playExpect(leasesPage.heading).toBeVisible();
    await playExpect.poll(() => activeCounts([leasesPath]), { timeout: 15_000 }).toEqual([1]);

    const roleBindingsPage = await navigation.openTabPage(KubernetesResources.RoleBindings);
    await playExpect(roleBindingsPage.heading).toBeVisible();
    await playExpect.poll(() => activeCounts([roleBindingsPath]), { timeout: 15_000 }).toEqual([1]);

    await navigation.openKubernetesDashboardPage();
    playExpect(await activeCounts(lazyPaths)).toEqual([1, 1]);
    // Lazy informers keep their watches open for 30 seconds after the last subscriber leaves.
    await new Promise(resolve => setTimeout(resolve, 20_000));
    playExpect(await activeCounts(lazyPaths)).toEqual([1, 1]);
    await playExpect.poll(() => activeCounts(lazyPaths), { timeout: 45_000 }).toEqual([0, 0]);

    await playExpect.poll(() => activeCounts(eagerPaths), { timeout: 15_000 }).toEqual([1, 1, 1, 1]);
  });

  test('go to nodes page', async () => {
    const nodesPage = await navigation.openTabPage(KubernetesResources.Nodes);
    await playExpect(nodesPage.heading).toBeVisible();
    await playExpect.poll(async () => nodesPage.isEmpty('No nodes')).toBeTruthy();
  });

  test('go to namespaces page', async () => {
    const namespacesPage = await navigation.openTabPage(KubernetesResources.Namespaces);
    await playExpect(namespacesPage.heading).toBeVisible();
    await playExpect.poll(async () => namespacesPage.rowsAreVisible()).toBeTruthy();
  });

  test('go to deployments page', async () => {
    const deploymentsPage = await navigation.openTabPage(KubernetesResources.Deployments);
    await playExpect(deploymentsPage.heading).toBeVisible();
    await playExpect.poll(async () => deploymentsPage.isEmpty('No deployments')).toBeTruthy();
  });

  test('go to pods page', async () => {
    const podsPage = await navigation.openTabPage(KubernetesResources.Pods);
    await playExpect(podsPage.heading).toBeVisible();
    await playExpect.poll(async () => podsPage.isEmpty('No pods')).toBeTruthy();
  });

  test('go to services page', async () => {
    const servicesPage = await navigation.openTabPage(KubernetesResources.Services);
    await playExpect(servicesPage.heading).toBeVisible();
    await playExpect.poll(async () => servicesPage.rowsAreVisible()).toBeTruthy();
  });

  test('go to ingresses & routes page', async () => {
    const ingresssRoutesPage = await navigation.openTabPage(KubernetesResources.IngressesRoutes);
    await playExpect(ingresssRoutesPage.heading).toBeVisible();
    await playExpect.poll(async () => ingresssRoutesPage.isEmpty('No ingresses or routes')).toBeTruthy();
  });

  test('go to endpoints page', async () => {
    const endpointsPage = await navigation.openTabPage(KubernetesResources.Endpoints);
    await playExpect(endpointsPage.heading).toBeVisible();
    await playExpect.poll(async () => endpointsPage.rowsAreVisible()).toBeTruthy();
  });

  test('go to endpoint slices page', async () => {
    const endpointSlicesPage = await navigation.openTabPage(KubernetesResources.EndpointSlices);
    await playExpect(endpointSlicesPage.heading).toBeVisible();
    await playExpect.poll(async () => endpointSlicesPage.rowsAreVisible()).toBeTruthy();
  });

  test('go to network policies page', async () => {
    const networkPoliciesPage = await navigation.openTabPage(KubernetesResources.NetworkPolicies);
    await playExpect(networkPoliciesPage.heading).toBeVisible();
    await playExpect.poll(async () => networkPoliciesPage.isEmpty('No networkpolicies')).toBeTruthy();
  });

  test('go to ingress classes page', async () => {
    const ingressClassesPage = await navigation.openTabPage(KubernetesResources.IngressClasses);
    await playExpect(ingressClassesPage.heading).toBeVisible();
    await playExpect.poll(async () => ingressClassesPage.isEmpty('No ingressclasses')).toBeTruthy();
  });

  test('go to httproutes page', async () => {
    const httpRoutesPage = await navigation.openTabPage(KubernetesResources.HTTPRoutes);
    await playExpect(httpRoutesPage.heading).toBeVisible();
    await playExpect.poll(async () => httpRoutesPage.isEmpty('No httproutes'), { timeout: 15_000 }).toBeTruthy();
  });

  test('go to gateway classes page', async () => {
    const gatewayClassesPage = await navigation.openTabPage(KubernetesResources.GatewayClasses);
    await playExpect(gatewayClassesPage.heading).toBeVisible();
    await playExpect
      .poll(async () => gatewayClassesPage.isEmpty('No gatewayclasses'), { timeout: 15_000 })
      .toBeTruthy();
  });

  test('go to gateways page', async () => {
    const gatewaysPage = await navigation.openTabPage(KubernetesResources.Gateways);
    await playExpect(gatewaysPage.heading).toBeVisible();
    await playExpect.poll(async () => gatewaysPage.isEmpty('No gateways'), { timeout: 15_000 }).toBeTruthy();
  });

  test('go to pvc page', async () => {
    const pvcPage = await navigation.openTabPage(KubernetesResources.PVCs);
    await playExpect(pvcPage.heading).toBeVisible();
    await playExpect.poll(async () => pvcPage.isEmpty('No persistentvolumeclaims')).toBeTruthy();
  });

  test('go to persistent volumes page', async () => {
    const pvPage = await navigation.openTabPage(KubernetesResources.PersistentVolumes);
    await playExpect(pvPage.heading).toBeVisible();
    await playExpect.poll(async () => pvPage.isEmpty('No persistentvolumes')).toBeTruthy();
  });

  test('go to storage classes page', async () => {
    const storageClassesPage = await navigation.openTabPage(KubernetesResources.StorageClasses);
    await playExpect(storageClassesPage.heading).toBeVisible();
    await playExpect.poll(async () => storageClassesPage.isEmpty('No storageclasses')).toBeTruthy();
  });

  test('go to serviceAccounts page', async () => {
    const serviceAccountsPage = await navigation.openTabPage(KubernetesResources.ServiceAccounts);
    await playExpect(serviceAccountsPage.heading).toBeVisible();
    await playExpect.poll(async () => serviceAccountsPage.isEmpty('No serviceaccounts')).toBeTruthy();
  });
  test('go to validatingWebhooks page', async () => {
    const validatingWebhooksPage = await navigation.openTabPage(KubernetesResources.ValidatingWebhookConfigs);
    await playExpect(validatingWebhooksPage.heading).toBeVisible();
    await playExpect
      .poll(async () => validatingWebhooksPage.isEmpty('No validatingwebhookconfigurations'))
      .toBeTruthy();
  });
  test('go to hpas page', async () => {
    const hpasPage = await navigation.openTabPage(KubernetesResources.HorizontalPodAutoscalers);
    await playExpect(hpasPage.heading).toBeVisible();
    await playExpect.poll(async () => hpasPage.isEmpty('No horizontalpodautoscalers')).toBeTruthy();
  });
  test('go to mutatingWebhooks page', async () => {
    const mutatingWebhooksPage = await navigation.openTabPage(KubernetesResources.MutatingWebhookConfigs);
    await playExpect(mutatingWebhooksPage.heading).toBeVisible();
    await playExpect.poll(async () => mutatingWebhooksPage.isEmpty('No mutatingwebhookconfigurations')).toBeTruthy();
  });
  test('go to leases page', async () => {
    const leasesPage = await navigation.openTabPage(KubernetesResources.Leases);
    await playExpect(leasesPage.heading).toBeVisible();
    await playExpect.poll(async () => leasesPage.isEmpty('No leases')).toBeTruthy();
  });
  test('go to runtimeClasses page', async () => {
    const runtimeClassesPage = await navigation.openTabPage(KubernetesResources.RuntimeClasses);
    await playExpect(runtimeClassesPage.heading).toBeVisible();
    await playExpect.poll(async () => runtimeClassesPage.isEmpty('No runtimeclasses')).toBeTruthy();
  });
  test('go to priorityClasses page', async () => {
    const priorityClassesPage = await navigation.openTabPage(KubernetesResources.PriorityClasses);
    await playExpect(priorityClassesPage.heading).toBeVisible();
    await playExpect.poll(async () => priorityClassesPage.rowsAreVisible()).toBeTruthy();
  });
  test('go to pdbs page', async () => {
    const pdbsPage = await navigation.openTabPage(KubernetesResources.PodDisruptionBudgets);
    await playExpect(pdbsPage.heading).toBeVisible();
    await playExpect.poll(async () => pdbsPage.isEmpty('No poddisruptionbudgets')).toBeTruthy();
  });
  test('go to limitRanges page', async () => {
    const limitRangesPage = await navigation.openTabPage(KubernetesResources.LimitRanges);
    await playExpect(limitRangesPage.heading).toBeVisible();
    await playExpect.poll(async () => limitRangesPage.isEmpty('No limitranges')).toBeTruthy();
  });
  test('go to resourceQuotas page', async () => {
    const resourceQuotasPage = await navigation.openTabPage(KubernetesResources.ResourceQuotas);
    await playExpect(resourceQuotasPage.heading).toBeVisible();
    await playExpect.poll(async () => resourceQuotasPage.isEmpty('No resourcequotas')).toBeTruthy();
  });

  test('go to clusterRoleBindings page', async () => {
    const clusterRoleBindingsPage = await navigation.openTabPage(KubernetesResources.ClusterRoleBindings);
    await playExpect(clusterRoleBindingsPage.heading).toBeVisible();
    await playExpect.poll(async () => clusterRoleBindingsPage.rowsAreVisible()).toBeTruthy();
  });

  test('go to clusterRoles page', async () => {
    const clusterRolesPage = await navigation.openTabPage(KubernetesResources.ClusterRoles);
    await playExpect(clusterRolesPage.heading).toBeVisible();
    await playExpect.poll(async () => clusterRolesPage.rowsAreVisible()).toBeTruthy();
  });

  test('go to roleBindings page', async () => {
    const roleBindingsPage = await navigation.openTabPage(KubernetesResources.RoleBindings);
    await playExpect(roleBindingsPage.heading).toBeVisible();
    await playExpect.poll(async () => roleBindingsPage.isEmpty('No rolebindings')).toBeTruthy();
  });

  test('go to roles page', async () => {
    const rolesPage = await navigation.openTabPage(KubernetesResources.Roles);
    await playExpect(rolesPage.heading).toBeVisible();
    await playExpect.poll(async () => rolesPage.isEmpty('No roles')).toBeTruthy();
  });

  test('go to configmaps & secrets page', async () => {
    const configMapsSecretsPage = await navigation.openTabPage(KubernetesResources.ConfigMapsSecrets);
    await playExpect(configMapsSecretsPage.heading).toBeVisible();
    await playExpect.poll(async () => configMapsSecretsPage.isEmpty('No configmaps or secrets')).toBeTruthy();
  });

  test('go to jobs page', async () => {
    const jobsPage = await navigation.openTabPage(KubernetesResources.Jobs);
    await playExpect(jobsPage.heading).toBeVisible();
    await playExpect.poll(async () => jobsPage.isEmpty('No jobs')).toBeTruthy();
  });

  test('go to cronjobs page', async () => {
    const cronjobsPage = await navigation.openTabPage(KubernetesResources.Cronjobs);
    await playExpect(cronjobsPage.heading).toBeVisible();
    await playExpect.poll(async () => cronjobsPage.isEmpty('No cronjobs')).toBeTruthy();
  });

  test('go to port forwarding page', async () => {
    const portForwardingPage = await navigation.openPortForwardingPage();
    await playExpect(portForwardingPage.heading).toBeVisible();
    await playExpect.poll(async () => portForwardingPage.isEmpty('No port forwarding configured')).toBeTruthy();
  });
});

test.describe('With resources', { tag: '@integration' }, () => {
  let navigation: KubernetesBar;

  test('deploy resources to cluster', async () => {
    const kubeConfigPathDst = path.resolve(__dirname, '..', 'tests', 'playwright', 'resources', 'kube-config');
    process.env.KUBECONFIG = kubeConfigPathDst;
    const yamlPath = path.resolve(__dirname, '..', '..', 'resources', 'cluster-resources.yaml');
    await createKubernetesResource(yamlPath);
  });

  test('Open Extension webview and verify the dashboard is connected and resources metrics are correct', async ({
    runner,
    page,
    navigationBar,
  }) => {
    // open the webview
    const [, webview] = await handleWebview(runner, page, navigationBar);

    navigation = new KubernetesBar(webview);
    await playExpect(navigation.title).toBeVisible();

    const dashboardPage = await navigation.openKubernetesDashboardPage();
    const status = await dashboardPage.getStatus();
    playExpect(status).toContain('Connected');
    await playExpect
      .poll(async () => dashboardPage.getCurrentActiveCountForResource(KubernetesResources.Nodes))
      .toBe(2);
    await playExpect.poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Nodes)).toBe(2);
    await playExpect
      .poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Namespaces))
      .toBe(5);
    await playExpect
      .poll(async () => dashboardPage.getCurrentActiveCountForResource(KubernetesResources.Deployments))
      .toBe(2);
    await playExpect
      .poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Deployments))
      .toBe(2);
    await playExpect.poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Pods)).toBe(2);
    await playExpect
      .poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Services))
      .toBe(5);
    await playExpect
      .poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.IngressesRoutes))
      .toBe(1);
    await playExpect.poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.PVCs)).toBe(1);
    await playExpect
      .poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.ConfigMapsSecrets))
      .toBe(4);
    await playExpect.poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Jobs)).toBe(1);
    await playExpect
      .poll(async () => dashboardPage.getCurrentTotalCountForResource(KubernetesResources.Cronjobs))
      .toBe(1);
  });

  test('go to node1 page', async () => {
    const nodesPage = await navigation.openTabPage(KubernetesResources.Nodes);
    await playExpect(nodesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await nodesPage.openResourceDetails('node1', KubernetesResources.Nodes);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to node2 page', async () => {
    const nodesPage = await navigation.openTabPage(KubernetesResources.Nodes);
    await playExpect(nodesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await nodesPage.openResourceDetails('node2', KubernetesResources.Nodes);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('nodes list displays internal IP', async () => {
    const nodesPage = await navigation.openTabPage(KubernetesResources.Nodes);
    await playExpect(nodesPage.heading).toBeVisible();

    const node1Row = await nodesPage.fetchKubernetesResource('node1');
    const node1IP = await nodesPage.getAttributeByRow(node1Row, 'Internal IP', KubernetesResources.Nodes);
    await playExpect(node1IP).toContainText('127.0.0.1');

    const node2Row = await nodesPage.fetchKubernetesResource('node2');
    const node2IP = await nodesPage.getAttributeByRow(node2Row, 'Internal IP', KubernetesResources.Nodes);
    await playExpect(node2IP).toContainText('192.168.1.162');
  });

  test('go to default namespace page', async () => {
    const namespacesPage = await navigation.openTabPage(KubernetesResources.Namespaces);
    await playExpect(namespacesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await namespacesPage.openResourceDetails(
      'default',
      KubernetesResources.Namespaces,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to deploy1 page', async () => {
    const deploymentsPage = await navigation.openTabPage(KubernetesResources.Deployments);
    await playExpect(deploymentsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await deploymentsPage.openResourceDetails(
      'deploy1',
      KubernetesResources.Deployments,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Stopped);
  });

  test('go to deploy2 page', async () => {
    const deploymentsPage = await navigation.openTabPage(KubernetesResources.Deployments);
    await playExpect(deploymentsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await deploymentsPage.openResourceDetails(
      'deploy2',
      KubernetesResources.Deployments,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Stopped);
  });

  test('go to pod1 page', async () => {
    const podsPage = await navigation.openTabPage(KubernetesResources.Pods);
    await playExpect(podsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await podsPage.openResourceDetails('pod1', KubernetesResources.Pods);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe('PENDING');
  });

  test('go to pod2 page', async () => {
    const podsPage = await navigation.openTabPage(KubernetesResources.Pods);
    await playExpect(podsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await podsPage.openResourceDetails('pod2', KubernetesResources.Pods);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe('PENDING');
  });

  test('go to svc1-clusterip page', async () => {
    const servicesPage = await navigation.openTabPage(KubernetesResources.Services);
    await playExpect(servicesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await servicesPage.openResourceDetails(
      'svc1-clusterip',
      KubernetesResources.Services,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to svc2-externalname page', async () => {
    const servicesPage = await navigation.openTabPage(KubernetesResources.Services);
    await playExpect(servicesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await servicesPage.openResourceDetails(
      'svc2-externalname',
      KubernetesResources.Services,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to svc3-loadbalancer page', async () => {
    const servicesPage = await navigation.openTabPage(KubernetesResources.Services);
    await playExpect(servicesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await servicesPage.openResourceDetails(
      'svc3-loadbalancer',
      KubernetesResources.Services,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to svc4-nodeport page', async () => {
    const servicesPage = await navigation.openTabPage(KubernetesResources.Services);
    await playExpect(servicesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await servicesPage.openResourceDetails(
      'svc4-nodeport',
      KubernetesResources.Services,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to ingress1 page', async () => {
    const ingressesRoutesPage = await navigation.openTabPage(KubernetesResources.IngressesRoutes);
    await playExpect(ingressesRoutesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await ingressesRoutesPage.openResourceDetails(
      'ingress1',
      KubernetesResources.IngressesRoutes,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to configmap1 page', async () => {
    const configmapsSecretsPage = await navigation.openTabPage(KubernetesResources.ConfigMapsSecrets);
    await playExpect(configmapsSecretsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await configmapsSecretsPage.openResourceDetails(
      'configmap1',
      KubernetesResources.ConfigMapsSecrets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to secret1-generic page', async () => {
    const configmapsSecretsPage = await navigation.openTabPage(KubernetesResources.ConfigMapsSecrets);
    await playExpect(configmapsSecretsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await configmapsSecretsPage.openResourceDetails(
      'secret1-generic',
      KubernetesResources.ConfigMapsSecrets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to secret2-docker-registry page', async () => {
    const configmapsSecretsPage = await navigation.openTabPage(KubernetesResources.ConfigMapsSecrets);
    await playExpect(configmapsSecretsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await configmapsSecretsPage.openResourceDetails(
      'secret2-docker-registry',
      KubernetesResources.ConfigMapsSecrets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to secret3-tls page', async () => {
    const configmapsSecretsPage = await navigation.openTabPage(KubernetesResources.ConfigMapsSecrets);
    await playExpect(configmapsSecretsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await configmapsSecretsPage.openResourceDetails(
      'secret3-tls',
      KubernetesResources.ConfigMapsSecrets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to job1 page', async () => {
    const jobsPage = await navigation.openTabPage(KubernetesResources.Jobs);
    await playExpect(jobsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await jobsPage.openResourceDetails('job1', KubernetesResources.Jobs);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Starting);
  });

  test('go to cronjob1 page', async () => {
    const cronjobsPage = await navigation.openTabPage(KubernetesResources.Cronjobs);
    await playExpect(cronjobsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await cronjobsPage.openResourceDetails('cronjob1', KubernetesResources.Cronjobs);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to pv1 page', async () => {
    const pvPage = await navigation.openTabPage(KubernetesResources.PersistentVolumes);
    await playExpect(pvPage.heading).toBeVisible();

    const kubernetesResourceDetails = await pvPage.openResourceDetails('pv1', KubernetesResources.PersistentVolumes);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
  });

  test('go to storage-class1 page', async () => {
    const storageClassesPage = await navigation.openTabPage(KubernetesResources.StorageClasses);
    await playExpect(storageClassesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await storageClassesPage.openResourceDetails(
      'storage-class1',
      KubernetesResources.StorageClasses,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
  });

  test('go to endpoint1 page', async () => {
    const endpointsPage = await navigation.openTabPage(KubernetesResources.Endpoints);
    await playExpect(endpointsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await endpointsPage.openResourceDetails(
      'endpoint1',
      KubernetesResources.Endpoints,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to network-policy1 page', async () => {
    const networkPoliciesPage = await navigation.openTabPage(KubernetesResources.NetworkPolicies);
    await playExpect(networkPoliciesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await networkPoliciesPage.openResourceDetails(
      'network-policy1',
      KubernetesResources.NetworkPolicies,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to ingress-class1 page', async () => {
    const ingressClassesPage = await navigation.openTabPage(KubernetesResources.IngressClasses);
    await playExpect(ingressClassesPage.heading).toBeVisible();
    await playExpect.poll(async () => ingressClassesPage.rowsAreVisible()).toBeTruthy();

    const kubernetesResourceDetails = await ingressClassesPage.openResourceDetails(
      'ingress-class1',
      KubernetesResources.IngressClasses,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to httproute1 page', async () => {
    const httpRoutesPage = await navigation.openTabPage(KubernetesResources.HTTPRoutes);
    await playExpect(httpRoutesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await httpRoutesPage.openResourceDetails(
      'httproute1',
      KubernetesResources.HTTPRoutes,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to gateway-class1 page', async () => {
    const gatewayClassesPage = await navigation.openTabPage(KubernetesResources.GatewayClasses);
    await playExpect(gatewayClassesPage.heading).toBeVisible();
    await playExpect.poll(async () => gatewayClassesPage.rowsAreVisible()).toBeTruthy();

    const kubernetesResourceDetails = await gatewayClassesPage.openResourceDetails(
      'gateway-class1',
      KubernetesResources.GatewayClasses,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to gateway1 page', async () => {
    const gatewaysPage = await navigation.openTabPage(KubernetesResources.Gateways);
    await playExpect(gatewaysPage.heading).toBeVisible();
    await playExpect.poll(async () => gatewaysPage.rowsAreVisible()).toBeTruthy();

    const kubernetesResourceDetails = await gatewaysPage.openResourceDetails('gateway1', KubernetesResources.Gateways);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to daemonset1 page', async () => {
    const daemonSetsPage = await navigation.openTabPage(KubernetesResources.DaemonSets);
    await playExpect(daemonSetsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await daemonSetsPage.openResourceDetails(
      'daemonset1',
      KubernetesResources.DaemonSets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Stopped);
  });

  test('go to statefulset1 page', async () => {
    const statefulSetsPage = await navigation.openTabPage(KubernetesResources.StatefulSets);
    await playExpect(statefulSetsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await statefulSetsPage.openResourceDetails(
      'statefulset1',
      KubernetesResources.StatefulSets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe('DEGRADED');
  });

  test('go to replicaset1 page', async () => {
    const replicaSetsPage = await navigation.openTabPage(KubernetesResources.ReplicaSets);
    await playExpect(replicaSetsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await replicaSetsPage.openResourceDetails(
      'replicaset1',
      KubernetesResources.ReplicaSets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe('DEGRADED');
  });

  test('go to pvc1 page', async () => {
    const pvcsPage = await navigation.openTabPage(KubernetesResources.PVCs);
    await playExpect(pvcsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await pvcsPage.openResourceDetails('pvc1', KubernetesResources.PVCs);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Stopped);
  });

  test('go to endpointslice1 page', async () => {
    const endpointSlicesPage = await navigation.openTabPage(KubernetesResources.EndpointSlices);
    await playExpect(endpointSlicesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await endpointSlicesPage.openResourceDetails(
      'endpointslice1',
      KubernetesResources.EndpointSlices,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to serviceaccount1 page', async () => {
    const serviceAccountsPage = await navigation.openTabPage(KubernetesResources.ServiceAccounts);
    await playExpect(serviceAccountsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await serviceAccountsPage.openResourceDetails(
      'serviceaccount1',
      KubernetesResources.ServiceAccounts,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to role1 page', async () => {
    const rolesPage = await navigation.openTabPage(KubernetesResources.Roles);
    await playExpect(rolesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await rolesPage.openResourceDetails('role1', KubernetesResources.Roles);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to rolebinding1 page', async () => {
    const roleBindingsPage = await navigation.openTabPage(KubernetesResources.RoleBindings);
    await playExpect(roleBindingsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await roleBindingsPage.openResourceDetails(
      'rolebinding1',
      KubernetesResources.RoleBindings,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to clusterrole1 page', async () => {
    const clusterRolesPage = await navigation.openTabPage(KubernetesResources.ClusterRoles);
    await playExpect(clusterRolesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await clusterRolesPage.openResourceDetails(
      'clusterrole1',
      KubernetesResources.ClusterRoles,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to clusterrolebinding1 page', async () => {
    const clusterRoleBindingsPage = await navigation.openTabPage(KubernetesResources.ClusterRoleBindings);
    await playExpect(clusterRoleBindingsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await clusterRoleBindingsPage.openResourceDetails(
      'clusterrolebinding1',
      KubernetesResources.ClusterRoleBindings,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to resourcequota1 page', async () => {
    const resourceQuotasPage = await navigation.openTabPage(KubernetesResources.ResourceQuotas);
    await playExpect(resourceQuotasPage.heading).toBeVisible();

    const kubernetesResourceDetails = await resourceQuotasPage.openResourceDetails(
      'resourcequota1',
      KubernetesResources.ResourceQuotas,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to limitrange1 page', async () => {
    const limitRangesPage = await navigation.openTabPage(KubernetesResources.LimitRanges);
    await playExpect(limitRangesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await limitRangesPage.openResourceDetails(
      'limitrange1',
      KubernetesResources.LimitRanges,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to pdb1 page', async () => {
    const pdbsPage = await navigation.openTabPage(KubernetesResources.PodDisruptionBudgets);
    await playExpect(pdbsPage.heading).toBeVisible();

    const kubernetesResourceDetails = await pdbsPage.openResourceDetails(
      'pdb1',
      KubernetesResources.PodDisruptionBudgets,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to priorityclass1 page', async () => {
    const priorityClassesPage = await navigation.openTabPage(KubernetesResources.PriorityClasses);
    await playExpect(priorityClassesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await priorityClassesPage.openResourceDetails(
      'priorityclass1',
      KubernetesResources.PriorityClasses,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to runtimeclass1 page', async () => {
    const runtimeClassesPage = await navigation.openTabPage(KubernetesResources.RuntimeClasses);
    await playExpect(runtimeClassesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await runtimeClassesPage.openResourceDetails(
      'runtimeclass1',
      KubernetesResources.RuntimeClasses,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to lease1 page', async () => {
    const leasesPage = await navigation.openTabPage(KubernetesResources.Leases);
    await playExpect(leasesPage.heading).toBeVisible();

    const kubernetesResourceDetails = await leasesPage.openResourceDetails('lease1', KubernetesResources.Leases);
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to mutatingwebhook1 page', async () => {
    const mutatingWebhooksPage = await navigation.openTabPage(KubernetesResources.MutatingWebhookConfigs);
    await playExpect(mutatingWebhooksPage.heading).toBeVisible();

    const kubernetesResourceDetails = await mutatingWebhooksPage.openResourceDetails(
      'mutatingwebhook1',
      KubernetesResources.MutatingWebhookConfigs,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to validatingwebhook1 page', async () => {
    const validatingWebhooksPage = await navigation.openTabPage(KubernetesResources.ValidatingWebhookConfigs);
    await playExpect(validatingWebhooksPage.heading).toBeVisible();

    const kubernetesResourceDetails = await validatingWebhooksPage.openResourceDetails(
      'validatingwebhook1',
      KubernetesResources.ValidatingWebhookConfigs,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });

  test('go to hpa1 page', async () => {
    const hpasPage = await navigation.openTabPage(KubernetesResources.HorizontalPodAutoscalers);
    await playExpect(hpasPage.heading).toBeVisible();

    const kubernetesResourceDetails = await hpasPage.openResourceDetails(
      'hpa1',
      KubernetesResources.HorizontalPodAutoscalers,
    );
    await playExpect(kubernetesResourceDetails.heading).toBeVisible();
    await playExpect.poll(async () => kubernetesResourceDetails.getState()).toBe(KubernetesResourceState.Running);
  });
});

test.describe('Error notifications', { tag: '@integration' }, () => {
  uiStatusErrorsTests();
});

test.describe('Namespace change', { tag: '@integration' }, () => {
  let navigation: KubernetesBar;

  test('open webview', async ({ runner, page, navigationBar }) => {
    const [, webview] = await handleWebview(runner, page, navigationBar);
    navigation = new KubernetesBar(webview);
    const dashboardPage = await navigation.openKubernetesDashboardPage();
    playExpect(await dashboardPage.getStatus()).toContain('Connected');
  });

  // Lazy resources: ReplicaSets and DaemonSets
  test('replicasets page updates to ns2 resources when namespace changed on the same page', async () => {
    const replicaSetsPage = await navigation.openTabPage(KubernetesResources.ReplicaSets);
    await playExpect(replicaSetsPage.heading).toBeVisible();
    await replicaSetsPage.fetchKubernetesResource('replicaset1');

    await replicaSetsPage.changeNamespace('ns2');
    await replicaSetsPage.fetchKubernetesResource('replicaset2');

    await replicaSetsPage.changeNamespace('default');
    await replicaSetsPage.fetchKubernetesResource('replicaset1');
  });

  test('daemonsets page updates to ns2 resources when namespace changed on the same page', async () => {
    const daemonSetsPage = await navigation.openTabPage(KubernetesResources.DaemonSets);
    await playExpect(daemonSetsPage.heading).toBeVisible();
    await daemonSetsPage.fetchKubernetesResource('daemonset1');

    await daemonSetsPage.changeNamespace('ns2');
    await daemonSetsPage.fetchKubernetesResource('daemonset2');

    await daemonSetsPage.changeNamespace('default');
    await daemonSetsPage.fetchKubernetesResource('daemonset1');
  });

  // Eager resources: Deployments and Pods
  test('deployments page updates to ns2 resources when namespace changed on the same page', async () => {
    const deploymentsPage = await navigation.openTabPage(KubernetesResources.Deployments);
    await playExpect(deploymentsPage.heading).toBeVisible();
    await deploymentsPage.fetchKubernetesResource('deploy1');

    await deploymentsPage.changeNamespace('ns2');
    await deploymentsPage.fetchKubernetesResource('deploy3');

    await deploymentsPage.changeNamespace('default');
    await deploymentsPage.fetchKubernetesResource('deploy1');
  });

  test('pods page updates to ns2 resources when namespace changed on the same page', async () => {
    const podsPage = await navigation.openTabPage(KubernetesResources.Pods);
    await playExpect(podsPage.heading).toBeVisible();
    await podsPage.fetchKubernetesResource('pod1');

    await podsPage.changeNamespace('ns2');
    await podsPage.fetchKubernetesResource('pod3');

    await podsPage.changeNamespace('default');
    await podsPage.fetchKubernetesResource('pod1');
  });
});

test.describe.serial('Pod logs', { tag: ['@integration'] }, () => {
  podLogsTests();
});

test.describe('Watch cleanup', { tag: '@integration' }, () => {
  test('only eager resource watches remain after the admin tests', async ({ runner, page, navigationBar }) => {
    const proxyUrl = process.env.E2E_MITMPROXY_URL;
    if (!proxyUrl) {
      test.skip(true, 'Watch metrics are available only in the mitmproxy job');
      return;
    }
    test.setTimeout(90_000);

    const [, webview] = await handleWebview(runner, page, navigationBar);
    const navigation = new KubernetesBar(webview);
    const dashboardPage = await navigation.openKubernetesDashboardPage();
    playExpect(await dashboardPage.getStatus()).toContain('Connected');

    // OpenShift Routes are eager too, but the envtest cluster does not install that API.
    const eagerPaths = [
      '/api/v1/namespaces',
      '/api/v1/namespaces/default/configmaps',
      '/api/v1/namespaces/default/persistentvolumeclaims',
      '/api/v1/namespaces/default/pods',
      '/api/v1/namespaces/default/secrets',
      '/api/v1/namespaces/default/services',
      '/api/v1/nodes',
      '/apis/apps/v1/namespaces/default/deployments',
      '/apis/batch/v1/namespaces/default/cronjobs',
      '/apis/batch/v1/namespaces/default/jobs',
      '/apis/discovery.k8s.io/v1/namespaces/default/endpointslices',
      '/apis/networking.k8s.io/v1/namespaces/default/ingresses',
    ];
    const expectedWatches = eagerPaths
      .map(path => [path, 1] as const)
      .toSorted(([left], [right]) => left.localeCompare(right));

    await playExpect
      .poll(
        async () => {
          const metrics = await getProxyWatchMetrics(proxyUrl);
          return Object.entries(metrics.active_by_path).toSorted(([left], [right]) => left.localeCompare(right));
        },
        { timeout: 45_000 },
      )
      .toEqual(expectedWatches);
  });
});

test.describe('Dashboard extension API', { tag: '@integration' }, () => {
  dashboardApiTests();
});

test.describe(`Anonymous user`, { tag: ['@integration', '@anonymous'] }, () => {
  anonymousUserTests();
});
