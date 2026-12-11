/*
 * Copyright (c) Gala Games Inc. All rights reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { CAClient, HFClient, HFClientBuilder } from "./index";

describe("lazy Fabric root exports", () => {
  it("can be used as instance types as well as constructors", () => {
    // Given functions annotated with the root names as instance types
    const describeClient = (client: HFClient) => client.constructor.name;
    const describeBuilder = (builder: HFClientBuilder) => builder.constructor.name;
    const describeCa = (ca: CAClient) => ca.constructor.name;

    // When
    const constructors = [HFClient, HFClientBuilder, CAClient];

    // Then the annotations compile and the values are the constructors
    expect([describeClient, describeBuilder, describeCa].every((f) => typeof f === "function")).toBe(true);
    expect(constructors.every((c) => typeof c === "function")).toBe(true);
  });
});
