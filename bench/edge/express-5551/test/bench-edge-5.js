// bench edge case: "back" resolving to a host-changing malformed Referrer is also left unaltered
'use strict'

var express = require('../')
  , request = require('supertest');

describe('res', function(){
  describe('.location("back")', function(){
    it('should not encode a malformed referrer url', function(done){
      var app = express();

      app.use(function(req, res){
        res.location('back').end();
      });

      request(app)
      .get('/')
      .set('Referrer', 'http://google.com\\@apple.com')
      .expect('Location', 'http://google.com\\@apple.com')
      .expect(200, done)
    })
  })
})
