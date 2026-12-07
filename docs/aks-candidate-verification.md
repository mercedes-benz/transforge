<!-- Documents the AKS candidate verifier. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# AKS candidate verification

Kind remains the default. To opt the enterprise candidate build and deployment
verifier into AKS, configure these values for the worker or CLI:

| Setting | Value |
| --- | --- |
| `TF4_VERIFY_AKS_CONTEXT` | The approved AKS verification context, not `kind-tf4-verify`. |
| `TF4_VERIFY_KUBECONFIG` | An absolute kubeconfig path containing that context. |
| `TF4_VERIFY_ACR_HOST` | The ACR hostname, without a scheme or repository path. |
| `TF4_VERIFY_COSIGN_PUBLIC_KEY` | An absolute path to the approved Cosign public key. |

The worker needs `kubectl`, `regctl`, and `cosign` on its PATH. Give its
registry identity permission to push to `transforge4/verified-candidate` and
read the images and signatures used by verification. Separately, verify that
nodes on the AKS `agents` pool can pull those images: the worker's registry
credentials are not passed to the Jobs.

Confirm that the Crossplane Kubernetes provider runs as `provider-kubernetes`
in `crossplane-system`. The verifier creates a restricted temporary namespace
with default-deny networking and binds that service account to manage Jobs
there. The AKS Jobs select the `agents` pool and tolerate
`workload=tf4-agents:NoSchedule`. Prove network policy enforcement on the
target cluster before running a candidate.

Configure the builder, packager, and deployment helper images by immutable,
approved ACR digest. Maven mirror and offline cache requirements still apply;
see [the Console guide](console.md#egress-isolation). The build publishes the
candidate to ACR and checks that ACR reports the expected digest. Publication
does **not** sign the candidate. Before deployment verification can start its
Job, scan and sign that exact digest through the approved release process.
The verifier checks the Cosign signature before creating each AKS Job. Do not
mount a signing key on the worker or relax admission to run an unsigned image.
