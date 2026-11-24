// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.jupiter.api.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

class PomScopeTest {
  private static Document pom() throws Exception {
    String base = System.getProperty("basedir", ".");
    File file = new File(base, "pom.xml");
    DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
    factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
    return factory.newDocumentBuilder().parse(file);
  }

  // Direct children of parent named tag, in document order.
  private static List<Element> children(Element parent, String tag) {
    List<Element> found = new ArrayList<>();
    NodeList nodes = parent.getChildNodes();
    for (int i = 0; i < nodes.getLength(); i++) {
      if (nodes.item(i) instanceof Element child && child.getTagName().equals(tag)) {
        found.add(child);
      }
    }
    return found;
  }

  private static String text(Element parent, String tag) {
    List<Element> found = children(parent, tag);
    return found.isEmpty() ? "" : found.get(0).getTextContent().trim();
  }

  // The scope element of the project's own dependency groupId:artifactId (project/dependencies/dependency only, so a
  // dependencyManagement or plugin-level block is never read), or "compile" (Maven's default) when it has none.
  private static String scopeOf(Document doc, String groupId, String artifactId) {
    for (Element deps : children(doc.getDocumentElement(), "dependencies")) {
      for (Element dep : children(deps, "dependency")) {
        if (!text(dep, "groupId").equals(groupId) || !text(dep, "artifactId").equals(artifactId)) {
          continue;
        }
        String scope = text(dep, "scope");
        return scope.isEmpty() ? "compile" : scope;
      }
    }
    return null;
  }

  @Test
  void hibernateCoreIsProvidedByTheConsumer() throws Exception {
    // The adapter compiles against Hibernate but does not ship it.
    assertEquals("provided", scopeOf(pom(), "org.hibernate.orm", "hibernate-core"));
  }

  @Test
  void theScopeReaderSeesOtherDependenciesAsTheyAre() throws Exception {
    // Control: the same reader reports a dependency with no scope as compile and a test dependency as test, and
    // returns null for a dependency the pom does not declare.
    Document doc = pom();
    assertEquals("compile", scopeOf(doc, "com.fasterxml.jackson.core", "jackson-databind"));
    assertEquals("test", scopeOf(doc, "org.junit.jupiter", "junit-jupiter"));
    assertNotNull(scopeOf(doc, "software.amazon.constructsforquicksight", "cfq-core"));
    assertNull(scopeOf(doc, "org.example", "not-a-dependency"));
  }
}
